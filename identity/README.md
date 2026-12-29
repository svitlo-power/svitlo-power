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
| `/internal/v1/users/by-sub/:sub` | Private active-user safe record by OIDC subject |
| `/internal/v1/users/:id/login-history` | Private login history query |
| `/internal/v1/login-history` | Record a private login event |
| `/internal/v1/lookups/:name` | Private user lookup values |
| `/internal/v1/docs` | Generated OpenAPI documentation for the private API |
| `/internal/v1/openapi.json` | OpenAPI 3 document for the private API |
| `/health/live` | Liveness probe (200) |
| `/health/ready` | Readiness probe (200 when identity DB is connected, **503** otherwise) |
| `/metrics` | Prometheus metrics on dedicated `METRICS_PORT` (default `9094`) |

## Registered Clients

Four clients are registered — **no public/mobile OIDC clients** (public web
and mobile remain anonymous with `X-App-Token`):

| Client ID | Type | Grants | Notes |
| --- | --- | --- | --- |
| `admin-ui` | Public (PKCE required) | `authorization_code`, `refresh_token` | Admin SPA |
| `admin-bff` | Confidential | `urn:ietf:params:oauth:grant-type:token-exchange`, `client_credentials` | Exchanges user access tokens for `processing` JWTs (300s TTL) |
| `app-back-end` | Confidential service client | `client_credentials` | Requests `processing`-audience tokens with only `app-backend:processing` |
| `processing` | Confidential / Resource | `client_credentials` | Service client & resource audience (`urn:svitlo-power:processing`, JWT `aud: "processing"`) |

Set `IDENTITY_APP_BFF_CLIENT_SECRET` in the deployment secret store. It is
required in production and must match the app-back-end's server-side
configuration. The app-back-end sends it only to `/token`; it is never sent to
Processing or exposed to public/mobile clients.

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
It never writes to the source. The operator's `mongosh` session must already
be connected to the MongoDB container with an account that can read the source
and write the target. No source or target URI is needed: set both database
names in the script configuration and it selects them on the current
connection.

```bash
# Open mongosh inside the standalone MongoDB container. --password prompts.
docker exec -it <mongo_container_name> \
  mongosh --username <migration_user> --password --authenticationDatabase admin
```

Edit `sourceDatabase` and `targetDatabase` in the configuration block at the
top of [`scripts/migrate-identity-data.js`](./scripts/migrate-identity-data.js),
then paste the complete script into the authenticated mongosh prompt. It uses
full checksums and runs as a dry run by default:

```javascript
// Paste the complete migration script here after setting both database names.
```

The script prints a report without writing data. Resolve any reported
anomalies, then apply the backfill in the same shell:

```javascript
IDENTITY_MIGRATION_OPTIONS.dryRun = false;
main();
```

Before cutover, run delta sync in that shell to reconcile modified users and
append new login-history rows:

```javascript
IDENTITY_MIGRATION_OPTIONS.mode = "delta";
main();
```

Set `IDENTITY_MIGRATION_OPTIONS.checksum = "sample"` before running to compare
the first 1,000 documents sorted by `_id`; full checksums are the default. The
JSON report includes source and target counts, planned writes, duplicate-key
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
`roles`, `hasApiKey`, and `reportMode`. Password hashes, reset tokens, and
stored API tokens are never returned by reads. Reporter tokens and initial
password-reset tokens are only returned by their explicit creation operations.
Password verification accepts legacy bcrypt hashes and upgrades a valid login
to Argon2id.

### Roles and reporter tokens (Phase 7.9)

Identity users store explicit `roles` (`admin`, `reporter`) derived from the
legacy `is_reporter` flag (non-reporters keep admin access). Legacy `is_admin`
is ignored. Combined admin+reporter accounts keep both grants when stored as a
role list. OIDC access and ID tokens include a `roles` claim; reporter tokens
also include the `report_mode` claim.

Reporter token generation is gated by `FEATURE_ADMIN_UI_OIDC_ENABLED`:

- **on** — returns a long-lived Identity-signed RS256 reporter JWT
  (`iss`, `aud`, `sub`, `preferred_username`, `roles`, `report_mode`) that
  existing reporter clients use unchanged in the `Authorization: Bearer` header.
- **off** — keeps returning the legacy HS256 reporter token.

The back-end accepts Identity reporter tokens and validates the `reporter`
role, `report_mode`, and the current active account state through
`GET /internal/v1/users/by-sub/:sub`. Legacy HS256 reporter tokens remain
accepted while `FEATURE_LEGACY_REPORTER_AUTH_ENABLED` is true (default on).
See [`docs/operations/phase-7.9-reporter-auth.md`](../docs/operations/phase-7.9-reporter-auth.md)
for migration, rollback, and retirement steps.

## Phase 7.4 routing

The back-end and Processing call the private API at `IDENTITY_API_URL` and
authenticate with the shared `INTERNAL_API_TOKEN`. Enable
`FEATURE_USERS_VIA_IDENTITY` for user CRUD, profile/lookup reads,
reporter-token operations, and reporter/device user resolution. Enable
`FEATURE_LOGIN_HISTORY_VIA_IDENTITY` separately for login-history reads and
recording. Both flags default off so the retained `svitlo_power` collections
remain a rollback option.

Consumers pass through Identity's 400/404 and user-conflict 409 domain
responses, preserve 503 for Identity configuration/availability failures, and
map other upstream or transport failures to 502. They do not silently fall
back to the legacy collections when Identity fails. To roll back, disable the
relevant flag and restart the affected service; no image rebuild is required.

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
