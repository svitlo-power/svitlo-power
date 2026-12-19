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
