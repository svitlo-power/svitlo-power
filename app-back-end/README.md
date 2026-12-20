# NestJS app-back-end

The mobile BFF is a NestJS service. It has no MongoDB client or database
credentials; dashboard, power-log, outage-schedule, and push operations use the
private `INTERNAL_API_URL`. With `APP_BACKEND_OIDC_ENABLED=true`, the BFF gets a
short-lived Processing-audience access token from Identity; the default
transition mode continues to use `INTERNAL_API_TOKEN`. Redis is used only for
the optional dashboard snapshot cache and shared event subscription client.
HTTP logs are structured JSON with request IDs; app/service credentials and
push-device tokens are redacted. Helmet headers and Redis-backed route limits
are enabled by default.

## Health, metrics, and failure behaviour

- `GET /health/live` and `GET /health/ready` are the only routes that skip the
  `X-App-Token` check, so container probes can call them. Readiness requires
  this service's Redis and an authenticated internal API `/health`; it does not
  include the back-end's MongoDB status, so a database incident does not cascade
  into app-back-end restarts.
- `/health`, `/health/dashboard-snapshot`, and `/health/redis-dashboard` expose
  internal state and require the app token, as in the Python service.
- Prometheus metrics are served only on `METRICS_PORT` (default 9097) at
  `/metrics`; the public API is not reachable on that port. Metric names match
  the Python service (`redis_snapshot_*`, `service_version_info`) so the
  existing Grafana dashboards keep working. The version comes from the image's
  `/app/VERSION` (Docker build arg `VERSION`) or `APP_VERSION`.
- Rate limits fail open: if Redis is unavailable, requests are not throttled
  and a warning is logged at most every 30 seconds. Redis clients do not queue
  commands while disconnected, so requests never hang on Redis.
- Request bodies accept the camelCase aliases and the snake_case field names,
  matching the Pydantic models (`populate_by_name=True`). Power-log dates
  follow Python `datetime.fromisoformat` rules; values without an offset are UTC.

## Structure

- `src/config`: validated, typed environment configuration.
- `src/infrastructure/internal-api`: private domain API client provider.
- `src/infrastructure/redis` and `src/snapshots`: Redis connections and snapshot lifecycle.
- `src/dashboard`, `src/outages-schedule`, `src/push`, and `src/health`: feature controllers, services, DTOs, and modules.
- `src/http`: cross-cutting authentication, exception mapping, and validation.
- `src/metrics`: Prometheus registry and the dedicated metrics server.
- `@svitlo-power/shared-typescript` (`shared/typescript`): framework-independent
  API contracts and Redis clients. It is a separate npm workspace package with its
  own build and tests, imported only through `src/shared.ts`.

## Processing service authentication (Phase 7.8)

The app-back-end authenticates to Identity as the confidential `app-back-end`
client using client credentials. Identity issues a short-lived token with the
`processing` audience and the `app-backend:processing` scope. The token provider
caches each token until shortly before expiry, coalesces concurrent exchanges,
and bounds the token request with `IDENTITY_TOKEN_TIMEOUT_SECONDS`. Client
credentials are sent only to Identity; Processing receives only the bearer
access token. Domain API calls and snapshot-refresh requests use the same
provider. Token acquisition or refresh errors are surfaced and never trigger a
fallback to the shared token.

For rollout, keep `INTERNAL_API_TOKEN` configured in Identity, Processing, and
other legacy callers. Deploy the Identity client registration and new app and
Processing images, set the private `IDENTITY_APP_BACKEND_CLIENT_SECRET` in the
deployment secret store, then enable `APP_BACKEND_OIDC_ENABLED=true` for both
app-back-end and Processing. Identity is behind Compose's `identity` profile;
include it when starting the stack. Processing temporarily accepts both the
legacy token and a correctly scoped app-back-end token, while the app-back-end
uses only the selected mode. Public/mobile `APP_ACCESS_TOKEN` and
`X-App-Token` behavior is unchanged.

To roll back, set `APP_BACKEND_OIDC_ENABLED=false` for both services and restart
them. The shared `INTERNAL_API_TOKEN` must remain configured until the legacy
path is intentionally retired. Never put the client secret in a `VITE_*`
variable, browser configuration, or public API response.

## Local development

`app-back-end` and `shared/typescript` are npm workspaces of the repository root,
so dependencies are installed once from the root lockfile. Use the
repository-root `.env` and run:

```bash
npm ci                      # from the repository root
cd app-back-end
npm run start:dev           # tsc --watch for shared + app, node --watch to run
```

Set `INTERNAL_API_URL=http://127.0.0.1:5005/internal/v1/app` when the Processing
service is running on the host. For Identity mode, set
`IDENTITY_API_URL=http://127.0.0.1:8200`,
`IDENTITY_APP_BACKEND_CLIENT_SECRET`, and `APP_BACKEND_OIDC_ENABLED=true` in
both app-back-end and Processing environments. For legacy mode, keep
`INTERNAL_API_TOKEN` identical to the Processing service's token.
`APP_ACCESS_TOKEN` remains the mobile client's `X-App-Token`. Redis should be available at `REDIS_URI` (use
`redis://127.0.0.1:6379/0` on the host: the Docker hostname does not resolve
there, and startup waits silently until Redis connects); snapshot reads remain
disabled unless the existing publisher and consumer feature flags are enabled.

Run the app tests with `npm test` (it builds the shared package first). Run the
shared-package tests from the repository root with
`npm test -w @svitlo-power/shared-typescript`.
Use `npm run lint` and `npm run format:check` before submitting changes. Set
`API_DOCS_ENABLED=true` for a non-production environment to expose Swagger UI at
`/docs` and its OpenAPI document at `/docs/openapi.json`; docs are disabled in
production.

## Rollback

The previous Python implementation and Dockerfile remain in
`app-back-end-legacy`. Build its image with:

```bash
docker build -f app-back-end-legacy/Dockerfile -t svitlo-power-app-back-end-legacy .
```

For a Compose rollback, start the same service name with the legacy override:

```bash
docker compose -f docker-compose.yml -f docker-compose.app-back-end-legacy.yml up -d --build svitlo-power-app-back-end
```

Keep the previous production image and route available until Nest passes
contract, staging, readiness, and cutover checks. The legacy service requires
the existing Mongo configuration and migration service; do not pass those
settings to the Nest service.