# Svitlo Power Identity Service

Dedicated NestJS + `oidc-provider` (panva) OIDC provider backed by an **isolated MongoDB database** (`svitlo_power_identity`) with dedicated credentials that have no access to the main `svitlo_power` database.

## Endpoints

| Path | Description |
| --- | --- |
| `/.well-known/openid-configuration` | OIDC Discovery metadata |
| `/.well-known/jwks.json` | Public RS256 JWKS |
| `/auth` | Authorization Code + PKCE endpoint |
| `/token` | Token endpoint (`authorization_code`, `refresh_token`, `client_credentials`, `urn:ietf:params:oauth:grant-type:token-exchange`) |
| `/me` | UserInfo endpoint |
| `/token/introspection` | Token introspection |
| `/token/revocation` | Token revocation |
| `/interaction/:uid` | Login / consent interaction UI (replaces `devInteractions`) |
| `/internal/v1/users` | Private user list, filtering, and creation |
| `/internal/v1/users/:id` | Private user read, update, and deletion |
| `/internal/v1/users/by-name/:name` | Private active-user profile projection |
| `/internal/v1/users/:id/login-history` | Private login history query |
| `/internal/v1/login-history` | Record a private login event |
| `/internal/v1/lookups/:name` | Private user lookup values |
| `/internal/v1/docs` | Generated OpenAPI documentation for the private API |
| `/internal/v1/openapi.json` | OpenAPI 3 document for the private API |
| `/health/live` | Liveness probe (200) |
| `/health/ready` | Readiness probe (200 when identity DB is connected, **503** otherwise) |
| `/metrics` | Prometheus metrics on dedicated `METRICS_PORT` (default `9094`) |

## Registered Clients (Phase 7a)

Exactly **three** clients are registered — **no public/mobile clients** (public web and mobile remain anonymous with `X-App-Token`):

| Client ID | Type | Grants | Notes |
| --- | --- | --- | --- |
| `admin-ui` | Public (PKCE required) | `authorization_code`, `refresh_token` | Admin SPA |
| `admin-bff` | Confidential | `urn:ietf:params:oauth:grant-type:token-exchange`, `client_credentials` | Exchanges user access tokens for `processing` JWTs (300s TTL) |
| `processing` | Confidential / Resource | `client_credentials` | Service client & resource audience (`urn:svitlo-power:processing`, JWT `aud: "processing"`) |

## Database Provisioning & Isolation

Provision the dedicated database and isolated user (`readWrite` on `svitlo_power_identity` only):

```bash
mongosh "$MONGO_ADMIN_URI" \
  --file identity/scripts/init-identity-db.js
```

Verify credential isolation (read/write succeeds in `svitlo_power_identity`, and reads/writes to `MONGO_DB` and cluster-wide `listDatabases` fail with Unauthorized code 13):

```bash
mongosh "$IDENTITY_MONGO_URI" \
  --file identity/scripts/verify-identity-db-isolation.js
```

## Migrating users and login history

This migration is a manual operational script intended to be run by a
privileged operator with read access to the source and write access to the
Identity database. Never run it from application startup, deployment, or CI.
It never writes to the source. Keep the source URI's
credentials out of the script and shell history. Run `mongosh` inside the
MongoDB Docker container so the host machine does not need `mongosh` installed.
Pass the URIs from the operator's environment; `MONGO_URI` must be reachable
from inside the MongoDB container, and `IDENTITY_MONGO_URI` must point to the
target Identity database.

```bash
# Replace svitlo-power-mongo with the MongoDB container name on this host.
# Full checksums are the default. SOURCE_MONGO_DB uses MONGO_DB.
docker exec -i \
  -e MONGO_URI="$MONGO_URI" \
  -e IDENTITY_MONGO_URI="$IDENTITY_MONGO_URI" \
  -e SOURCE_MONGO_DB="$MONGO_DB" \
  -e IDENTITY_MIGRATION_DRY_RUN=true \
  svitlo-power-mongo \
  sh -c 'mongosh "$MONGO_URI" --file /dev/stdin' \
  < identity/scripts/migrate-identity-data.js

# After reviewing the report and resolving anomalies, apply the backfill.
docker exec -i \
  -e MONGO_URI="$MONGO_URI" \
  -e IDENTITY_MONGO_URI="$IDENTITY_MONGO_URI" \
  -e SOURCE_MONGO_DB="$MONGO_DB" \
  svitlo-power-mongo \
  sh -c 'mongosh "$MONGO_URI" --file /dev/stdin' \
  < identity/scripts/migrate-identity-data.js

# Reconcile modified users and append new login-history rows before cutover.
docker exec -i \
  -e MONGO_URI="$MONGO_URI" \
  -e IDENTITY_MONGO_URI="$IDENTITY_MONGO_URI" \
  -e SOURCE_MONGO_DB="$MONGO_DB" \
  -e IDENTITY_MIGRATION_MODE=delta \
  svitlo-power-mongo \
  sh -c 'mongosh "$MONGO_URI" --file /dev/stdin' \
  < identity/scripts/migrate-identity-data.js
```

Alternatively, set `IDENTITY_MIGRATION_DRY_RUN=true` for a dry run.
`SOURCE_MONGO_DB` selects the source database and defaults to `MONGO_DB` in the
commands above. Add `-e IDENTITY_MIGRATION_CHECKSUM=sample` to `docker exec` to
compare the first 1,000 documents sorted by `_id`. Set other migration options
in the container environment or use a
`mongosh --eval` invocation to set `globalThis.IDENTITY_MIGRATION_OPTIONS`.
The JSON report includes source and target counts, planned writes, duplicate-key
checks, schema anomalies, password hash formats, required indexes, and
checksums. Dry-run does not create collections or indexes and does not write
documents.

Delta mode scans the complete source and reconciles by `_id`, so it finds
modified users and appended login rows without a timestamp watermark. User
records are upserted with their original `_id`; the immutable OIDC `sub` is a
UUIDv5 derived from that ID. Existing bcrypt hashes are retained and upgraded
to Argon2id by Identity after a successful login. Unsupported hash formats and
duplicate `name`, `sub`, or non-null `api_key` values fail preflight.

`login_history` remains a MongoDB time-series collection. MongoDB does not
support upserts or unique indexes on time-series collections, so the script
preserves each source `_id` on insert and checks for an existing `_id` before
inserting. Existing rows are append-only: a changed row is reported as an
error rather than overwritten. Run only one migration at a time. The
`user_id`/`login_time` query index is recreated; uniqueness of time-series
`_id` values is not enforced by MongoDB.

Runbook: dry-run the backfill, resolve reported anomalies, apply the backfill,
run delta sync before cutover, and require matching counts and full checksums
in the final report. For rollback, leave the legacy collections untouched and
route reads back to `svitlo_power`; re-sync the Identity target after resolving
any target-only records.

## Private user API

The versioned `/internal/v1` user and login-history routes require
`Authorization: Bearer $INTERNAL_API_TOKEN`. They fail closed with `401` if the
token is missing, incorrect, or not configured. Configure the same internal
token for Identity, Processing, and any back-end caller; use network policy or
mTLS at the service boundary as additional transport protection.

User read responses include only `id`, `name`, active/reporter/admin flags,
`hasApiKey`, and `reportMode`. Password hashes, reset tokens, and stored API
tokens are never returned by reads. Reporter tokens and initial password-reset
tokens are only returned by their explicit creation operations. Reporter JWTs
use the shared `JWT_SECRET_KEY` for compatibility with existing reporter
clients. Password verification accepts legacy bcrypt hashes and upgrades a
valid login to Argon2id.

## Local Development

```bash
npm run build -w svitlo-power-identity
npm run lint -w svitlo-power-identity
npm run format:check -w svitlo-power-identity
npm test -w svitlo-power-identity
```

Run via Docker Compose (behind the `identity` profile):

```bash
docker compose --profile identity up -d --build svitlo-power-identity
```

## Optional / Future Work (Not Blocking Phase 7a)

The following items are intentionally deferred out of Phase 7a:

- **MFA (TOTP / WebAuthn)**: Optional enhancement after admin cutover.
- **Email password reset**: Deferred; existing `password_reset_token` / `reset_token_expiration` fields are preserved on `users` for compatibility.
- **Multi-AZ High Availability**: Single instance is sufficient for Phase 7a rollout; horizontal scaling (2+ replicas backed by shared MongoDB) can be enabled when required in Phase 7c.
