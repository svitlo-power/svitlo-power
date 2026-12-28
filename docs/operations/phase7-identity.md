# Phase 7 — Identity production runbook

This runbook covers enabling the Identity service and the related Phase 7
rollout flags for the Admin UI, user APIs, login history, and Processing.

**Deployment model:** production servers pull images from the registry via
`./deploy-registry.sh <tag>`. Do not run `docker compose build` on production.

## 1. Prepare the identity database

Identity uses a separate MongoDB database and a least-privilege user. Run the
provisioning script as a MongoDB administrator (from a host with `mongosh`, or
inside the MongoDB container):

```bash
export IDENTITY_MONGO_PASSWORD='<from .env>'
export IDENTITY_MONGO_DB='svitlo_power_identity'
export IDENTITY_MONGO_USER='identity_app'
export MONGO_DB='svitlo_power'

mongosh "$MONGO_ADMIN_URI" --file identity/scripts/init-identity-db.js
```

Verify isolation (this must succeed for the identity DB and fail for the main
`MONGO_DB`):

```bash
mongosh "$IDENTITY_MONGO_URI" \
  --file identity/scripts/verify-identity-db-isolation.js
```

## 2. Prepare `.env`

From the repository root on the deployment host:

```bash
node scripts/prepare-identity-env.mjs \
  --admin-url https://admin.example.com
```

The script:

- creates missing secrets: `IDENTITY_COOKIE_KEYS`, `IDENTITY_JWKS_JSON`
  (RS256 keypair), `IDENTITY_ADMIN_BFF_CLIENT_SECRET`,
  `IDENTITY_PROCESSING_CLIENT_SECRET`, `IDENTITY_APP_BFF_CLIENT_SECRET`,
  `INTERNAL_API_TOKEN`, `JWT_SECRET_KEY`, `SECRET_KEY`;
- generates `IDENTITY_MONGO_PASSWORD` and updates `IDENTITY_MONGO_URI` when the
  current URI is missing or still contains `change-me`;
- sets the public admin host values: `ADMIN_UI_BASE_URL`,
  `IDENTITY_ISSUER`, `IDENTITY_PROXY_PATH=/api/identity`, callback and
  post-logout redirect URIs;
- preserves existing non-empty values by default; `--force` rotates
  Identity-owned secrets only, and `--force-shared` is required to rotate
  shared values such as `INTERNAL_API_TOKEN`, `JWT_SECRET_KEY`, or `SECRET_KEY`;
- writes a `.env.bak` backup and never prints secret values.

Review the resulting file and keep it out of Git. Confirm `IDENTITY_API_URL`
points to the private service name (`http://svitlo-power-identity:8200`) and
that Identity has no public host port. The production compose configuration
only publishes the metrics port (`IDENTITY_METRICS_PORT`, bound to
`127.0.0.1`).

## 3. Migrate users and login history (first rollout)

Use the manual migration script documented in `identity/README.md`:

1. run a dry run and resolve reported anomalies;
2. apply the backfill;
3. run delta mode immediately before cutover;
4. verify source/target counts and checksums.

Until the cutover flags are enabled, the legacy `svitlo_power` collections
remain the rollback source of truth.

## 4. Pull and start the deployment

Make sure the tag to deploy is available in the registry, then deploy from the
repository root:

```bash
./deploy-registry.sh <tag>
```

`deploy-registry.sh` pulls `svitlo-power-identity` together with the other
service images and starts compose with the `identity` profile. Check status:

```bash
docker compose --profile identity ps
docker compose --profile identity logs --tail=100 svitlo-power-identity
```

## 5. Enable Phase 7 features

Feature flags are shared by all services through `.env`. Enable them in the
order appropriate to your rollout, then recreate the affected containers with
`./deploy-registry.sh <tag>` (or restart the relevant services):

```dotenv
FEATURE_USERS_VIA_IDENTITY=true
FEATURE_LOGIN_HISTORY_VIA_IDENTITY=true
FEATURE_ADMIN_UI_OIDC_ENABLED=true
```

Notes:

- `FEATURE_ADMIN_UI_OIDC_ENABLED` gates the Admin UI BFF OIDC login and the
  Processing delegated-admin token validation.
- Identity is never exposed directly to browsers. The Admin BFF and back-end
  relay only the browser-facing OIDC endpoints and perform token exchange,
  refresh, revocation, discovery, and key retrieval server-to-server.
- Public web and mobile applications continue to use the existing
  `X-App-Token` contract.

## 6. Smoke checks

After cutover:

- `GET /api/app/features` on the admin host returns
  `{"adminUiOidcEnabled":true}`;
- admin login stays on the Admin UI and succeeds; no Identity HTML UI is
  served;
- `/api/auth/profile` returns the logged-in admin;
- protected state-changing requests without the CSRF header are rejected;
- users, reporter tokens, login history, buildings, stations, messages, and
  settings screens work through the admin UI;
- `docker compose --profile identity ps` shows Identity healthy and port
  `8200` is not published.

## 7. Rollback

To restore the legacy admin login path, set:

```dotenv
FEATURE_ADMIN_UI_OIDC_ENABLED=false
```

and redeploy/recreate the affected services. Existing BFF OIDC sessions can be
invalidated by clearing the Redis `admin_oidc:*` keys, and users return to the
legacy login flow. Keep the existing legacy `JWT_SECRET_KEY` and
`INTERNAL_API_TOKEN` available during the rollout window. Identity data can
remain in place while the legacy collections continue to serve traffic.

For Identity user API rollback, disable `FEATURE_USERS_VIA_IDENTITY` and/or
`FEATURE_LOGIN_HISTORY_VIA_IDENTITY`; no image rebuild is required.
