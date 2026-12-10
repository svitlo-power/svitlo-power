# Grid Reporter: Keep Separate, Rewrite to NestJS

> **Decision record for [svitlo-power/svitlo-power#222](https://github.com/svitlo-power/svitlo-power/issues/222)**
> (Phase 6.7: Evaluate grid-reporter consolidation).
>
> **Decision: keep `grid-reporter` as a separate, independently deployable
> service, and rewrite it from Python to NestJS/TypeScript.** Do not merge it
> into Processing. The implementation is tracked in the follow-up issue
> linked at the end of this document; this document is the evaluation and
> the contract the rewrite must preserve.

## 1. What grid-reporter does today

`grid-reporter/` is a small Python service (aiohttp + APScheduler, ~600 LOC
of application code plus tests). One `ClientWorker` per client polls the
Deye cloud for one station and reports grid on/off transitions to the
back-end over HTTP. It never touches MongoDB.

| Concern | Current behaviour |
| --- | --- |
| Clients | Loaded at startup from `clients.json` (`CLIENTS_PATH`, file or directory of `*.json`). Each entry: `client_id`, `station_id`, nested `deye` credentials (`base_url`, `app_id`, `app_secret`, `email`, `password`), optional `poll_interval`, optional per-client `ext_data_url` / `ext_data_token`. |
| Deye polling | `BaseDeyeClient.get_station_data(station_id)` → `POST {base_url}/station/latest` with `{stationId}`. Token via `POST {base_url}/account/token?appId=…` (SHA-256 password hash), one refresh-and-retry on 401 / token `msg`. |
| Cadence | Per-client `poll_interval` (seconds), falling back to `POLL_INTERVAL` (default **240 s**). APScheduler interval job per client, `max_instances=1`, `coalesce=True`, `misfire_grace_time=30`. |
| Grid-state derivation | `grid_state = abs(grid_power) > 0.1` (`GRID_POWER_THRESHOLD`), where `grid_power` is the first present of `gridPower`, `grid_power`, `purchasePower`, `purchase_power`, `wirePower`, `wire_power` in the Deye payload. Numbers rounded to 3 decimals. |
| Change detection | Compares against the last **successfully reported** state in `state.json` (`STATE_PATH`). Posts only on change (first observation always posts). State is saved **only after** a successful POST, so a failed POST is retried on the next tick. |
| Reporting | `POST {ext_data_url}` with body `{"grid_power": {"state": <bool>}}`, `Content-Type: application/json`, `Authorization: Bearer <token>` (per-client token wins over `EXT_DATA_TOKEN`; a token already starting with `Bearer ` is sent as-is). Any status ≥ 400 is a failure. |
| Health / metrics | Separate aiohttp server on `HEALTH_PORT` (default 8081; compose sets 9099): `GET /health`, `GET /health/live` → `{"status": "alive"}`, `GET /health/ready`, `GET /metrics` (Prometheus). Health checks: `deye_clients` (clients file loads), `state_store` (path usable). |
| Metrics | `job_execution_duration_seconds{job_id,service}`, `job_execution_success_total{job_id,service}`, `job_execution_failure_total{job_id,service,error_type}`, `service_version_info{service="grid-reporter",version}`. Job ids are `client_poll_<client_id>`. |
| Config | Env: `POLL_INTERVAL`, `DEYE_BASE_URL` (fallback base URL), `EXT_DATA_URL`, `EXT_DATA_TOKEN`, `CLIENTS_PATH`, `STATE_PATH`, `HTTP_TIMEOUT` (default 20 s), `LOG_LEVEL`, `HEALTH_PORT`. `.env` via `python-dotenv`. |
| Deployment | Own image (`grid-reporter/Dockerfile`, `python:3.12-slim`), own compose service `svitlo-power-grid-reporter`, `clients.json`/`state.json` bind-mounted from the repo checkout, depends on `svitlo-power-front-end` being healthy, `stop_grace_period: 10s`. |

Two production clients exist today (240 s and 120 s intervals), both
pointing at `https://svitlo-power.pp.ua/api/ext-data/grid-power` with
per-client reporter JWTs.

## 2. Q1 — Does it duplicate the Deye polling in back-end / Processing?

**Partially, by construction — and the overlap is the point.**

- The back-end (and, after 6.3a, Processing) polls **every** `Station` in
  MongoDB every `DEYE_FETCH_INTERVAL` seconds (default 120 s), using the
  per-connection credentials in `station_connections` (Fernet-encrypted,
  decrypted with `SECRET_KEY`). It writes full station telemetry to
  `stations_data` and refreshes the dashboard snapshot.
- grid-reporter polls **only** the stations listed in `clients.json`
  (2 today), with **plaintext** per-client credentials from that file, at
  120–240 s. It writes nothing to MongoDB; it derives a boolean grid state
  and posts it to `/api/ext-data/grid-power`, which creates an `ext_data`
  row attributed to the reporter user named in the JWT `sub`.

So for those 2 stations, the same Deye `station/latest` call happens twice
per interval (once for telemetry/snapshot, once for the reporter signal),
under two different credential sets. The duplication is real but small:
2 stations × ~1 call/2 min. The outputs are **not** interchangeable:

- The back-end/Processing path cannot produce the reporter signal: it has
  no reporter identity, and `ext_data` rows must be attributed to the
  reporter user (`add_ext_data(user_name=claims["sub"], …)`).
- grid-reporter cannot produce telemetry/snapshots: it has no MongoDB
  access and no station registry.

Merging would not remove the second Deye call unless Processing also
took over reporter attribution — which is exactly the token problem in
§4. Keeping the services separate keeps the duplication at its current,
quantified minimum: one extra `station/latest` call per reporter station
per poll interval.

## 3. Q2 — Merge into Processing, or keep separate?

**Keep separate.** Reasons:

1. **Different trust boundary.** grid-reporter holds third-party client
   credentials (building owners' Deye accounts) in a mounted file and a
   reporter bearer token per client. Processing holds `SECRET_KEY` and
   decrypts `station_connections`. Merging puts plaintext third-party
   credentials and the MongoDB-decryption key in one process, and forces
   the multi-tenant secret model in §4.3 for no functional gain.
2. **Different failure domain.** grid-reporter is a leaf reporter: if it
   dies, the dashboard keeps working and only the reporter-derived grid
   signal goes stale. If it were a Processing job, a Processing outage or
   a bad deploy would take the reporter signal down with the snapshot
   builder, and vice versa.
3. **Different deploy cadence.** Adding/removing a reporter client today
   is a `clients.json` edit + restart of one tiny container. In
   Processing it would be a config/secret change in the service that owns
   snapshot publishing — a much heavier blast radius for a routine action.
4. **The lease argument does not apply.** Processing jobs need Redis
   leases because multiple replicas must not double-write. grid-reporter
   runs as a single instance; its per-client `max_instances=1` job guard
   is sufficient. Merging would add a lease, a Redis dependency, and a
   second deployment unit to coordinate, to protect a workload that is
   already single-writer by deployment.
5. **Cost of keeping separate is small and bounded** (§5).

The rewrite to NestJS removes the actual pain of the current service —
a second language/runtime, a second Deye client implementation, a second
health/metrics stack — without changing its deployment shape.

## 4. Q3/Q4 — The `/api/ext-data/*` contract and what must survive

### 4.1 The reporter contract (must not change)

grid-reporter is a **client** of exactly one route:

```
POST /api/ext-data/grid-power
Authorization: Bearer <reporter JWT>     (HS256, JWT_SECRET_KEY)
Content-Type: application/json

{"grid_power": {"state": true|false}}
```

Server side today (`back-end/app/routes/ext_data.py`):

- Auth: `jwt_reporter_only` — valid JWT **and** `is_reporter == true`
  claim, else `403`. The JWT `sub` is the reporter username.
- Body: `GridPowerRequest { grid_power: { state: bool } }`
  (`back-end/app/models/api/ext_data.py`). No other fields are read.
- Effect: `ExtDataService.add_ext_data(user_name=sub, grid_state=state)`
  looks the user up by name, inserts an `ext_data` document
  (`user_id`, `grid_state`, `received_at = now UTC`), broadcasts
  `ext_data_updated`, refreshes/publishes the dashboard snapshot.
  Unknown user → `500`. Success → `200 {"status": "ok"}`.

The rewrite must preserve, byte-for-byte on the wire:

- the path (`EXT_DATA_URL` is a single configured URL per client or
  globally; the service must not hard-code a different path),
- the request body shape `grid_power.state`,
- the `Authorization: Bearer …` header construction (per-client token
  overrides the global one; an already-`Bearer `-prefixed token is sent
  unchanged),
- the change-only posting semantics (post on first observation and on
  every state flip; persist state only after a successful POST),
- failure tolerance: Deye unavailable, missing `grid_state`, or a failed
  POST must log and skip — never crash the tick, never advance state.

### 4.2 What breaks if `/api/ext-data/*` moves to Processing (Phase 6.2 / #233)

Nothing in grid-reporter breaks **as long as the contract above survives
at the same URL**. The reporter posts to one configured `EXT_DATA_URL`
with a bearer token; it does not care which service answers. Concretely:

- **6.2a/6.2b (admin reads/mutations)** move the `jwt_required` routes
  (`list`, `create`, `delete`, `get by id`). grid-reporter never calls
  them. No impact.
- **#233 (reporter routes to Processing)** is the only move that touches
  grid-reporter, and only if it preserves: the public path
  `/api/ext-data/grid-power`, the `grid_power.state` body, reporter-only
  authorization (`is_reporter` claim), and acceptance of the existing
  reporter JWTs. #233 already records that Processing cannot verify
  reporter HS256 tokens today (`InternalTokenGuard` accepts only
  `INTERNAL_API_TOKEN`) and recommends sequencing after Phase 7 (#189).
  Until then the back-end must keep serving this route.
- If the URL ever changes, the fix is configuration only: update
  `ext_data_url` per client in `clients.json` (or `EXT_DATA_URL`).
  No code change — the rewrite must keep the URL fully configurable.

### 4.3 If it were merged (why we are not doing it)

For completeness: merging into Processing would require multi-tenant Deye
polling with per-client plaintext credentials alongside the
`station_connections` Fernet model — i.e. a second secret store, a second
decryption path, reporter-token verification in Processing (blocked on
#189), and a Redis lease for the reporter job. That is strictly more
machinery than the separate service, for the same external behaviour.
This confirms the decision in §3.

## 5. Q5 — Cost of keeping it separate

| Cost | Size |
| --- | --- |
| Duplicated Deye polling | 1 extra `station/latest` call per reporter station per interval (2 stations today, 120–240 s cadence). Negligible against Deye rate limits; already the production behaviour. |
| Second deployment | One small container, bind-mounted `clients.json`/`state.json`. After the rewrite it shares the Node base image and build pattern with Processing/app-back-end, but remains its own compose service and image. |
| Second lease | **None.** Single-instance deployment; per-client in-process overlap guard replaces the APScheduler `max_instances=1`. No Redis dependency is introduced. |
| Ops surface | Health/metrics endpoints must keep working (§6) so existing probes/dashboards do not break. |

## 6. The NestJS rewrite — target shape

New service: **`grid-reporter/` rewritten in place** as a NestJS package
(`svitlo-power-grid-reporter`), following the Processing/app-back-end
conventions. It stays a separate compose service with the same name,
ports, mounts, and env vars. No MongoDB, no Redis.

### 6.1 Module map (Python → NestJS)

| Python today | NestJS target |
| --- | --- |
| `run.py` + `app/main.py` | `src/main.ts` — `NestFactory.create`, shutdown hooks, version log |
| `app/settings.py` | `src/config/grid-reporter.config.ts` — `registerAs` + `validateEnvironment`, same env names/defaults |
| `app/config.py` (`ClientConfig.from_dict`) | `src/clients/client-config.ts` — parse/validate `clients.json` entries, same fallbacks (`deye` nested or flat, `DEYE_BASE_URL` default) |
| `app/service.py` (`load_clients`, `send_ext_data`) | `src/clients/clients.service.ts` (load) + `src/reporting/ext-data.client.ts` (POST with bearer construction) |
| `app/client_worker.py` | `src/polling/client-polling.service.ts` — one `pollAndSync(client)` per tick |
| `app/transformers.py` | `src/polling/station-data.ts` — pure functions: field aliases, `normalizeNumber` (round 3), `grid_state = abs(grid_power) > 0.1`, `isGridStateChanged` |
| `app/state_store.py` | `src/state/state-store.service.ts` — same file/dir semantics, same JSON shape |
| `app/scheduler.py` | `src/polling/polling.scheduler.ts` — per-client `setInterval` timers (Processing `DeyePollingScheduler` pattern), overlap guard per client, immediate first tick |
| `app/scheduler_metrics.py` | `src/metrics/metrics.service.ts` — see §6.3 |
| `app/health_checks.py` + `app/health_server.py` | `src/health/health.controller.ts` + `health.service.ts` — `GET /health`, `/health/live`, `/health/ready` on the app port (Processing pattern); `/metrics` on the metrics port |
| `shared/python/.../deye_api` | `@svitlo-power/shared-typescript` `BaseDeyeClient` (already a faithful port; used by Processing `DeyePollingJob`) |
| `requirements.txt`, `Dockerfile` (python) | `package.json` (NestJS 12, ESM, NodeNext — copy Processing), multi-stage `Dockerfile` (node:24-bookworm-slim, workspace layout) |

### 6.2 Behavioural parity requirements

The rewrite is a port, not a redesign. Tests must pin:

1. **Transformers**: alias precedence for `gridPower`/`grid_power`/
   `purchasePower`/`purchase_power`/`wirePower`/`wire_power`; rounding to
   3 decimals; `null` propagation; threshold `> 0.1` on the absolute
   value; `success=false` / missing data → skip.
2. **Change detection**: no previous state → post; same `grid_state` →
   no post, no state write; changed → post, save only on success.
3. **Reporting**: URL/token precedence (client > global), `Bearer `
   prefix handling, ≥400 → failure, network error → failure, body
   exactly `{"grid_power": {"state": bool}}`.
4. **Clients loading**: file or directory, `{"clients": [...]}` or bare
   array or single object, invalid entries logged and skipped, missing
   credentials → entry skipped (current `ValueError` path).
5. **State store**: file mode (`{client_id: state}` map) and directory
   mode (`<client_id>.json` per client); corrupt/missing file → `null`.
6. **Scheduler**: per-client interval (client `poll_interval` > global
   `POLL_INTERVAL` > 240 s), no overlapping ticks for the same client,
   graceful shutdown clears timers and closes clients.
7. **Health**: `/health/live` → `{"status": "alive"}`; `/health/ready`
   reflects `deye_clients` + `state_store` checks; `/health` returns the
   full report. (Processing returns `503` on not-ready; the Python
   service always returns 200 — the rewrite should follow the Processing
   convention and note it as an intentional, probe-compatible change:
   compose healthchecks treat non-2xx as unhealthy either way.)
8. **Config validation**: same env names and defaults
   (`POLL_INTERVAL=240`, `HTTP_TIMEOUT=20`, `HEALTH_PORT=8081`,
   `CLIENTS_PATH=clients.json`, `STATE_PATH=state.json`,
   `LOG_LEVEL=INFO`). Invalid integers fail startup loudly (Processing
   `validateEnvironment` pattern).

### 6.3 Metrics

Keep the Python series names so dashboards/alerts survive the cutover:

- `job_execution_duration_seconds{job_id,service="grid-reporter"}`
- `job_execution_success_total{job_id,service="grid-reporter"}`
- `job_execution_failure_total{job_id,service="grid-reporter",error_type}`
- `service_version_info{service="grid-reporter",version}`

with `job_id = client_poll_<client_id>`, recorded per tick (success,
failure with exception type name, duration). Use `@prometheus-io/client`
with a dedicated metrics port server (Processing `metrics.server.ts`
pattern) so `/metrics` is not exposed on the app port. Note: Processing
uses `processing_job_*` names for its own jobs; grid-reporter keeps the
legacy `job_execution_*` names because its dashboards already filter on
them — do not rename in the rewrite.

### 6.4 Deployment parity

- Same compose service name `svitlo-power-grid-reporter`, same image
  name, same `HEALTH_PORT=9099` override, same bind mounts
  (`clients.json`, `state.json`), same `depends_on`, same
  `stop_grace_period`.
- Add `grid-reporter` to root `package.json` workspaces + a
  `build:grid-reporter` script, mirroring `processing`/`app-back-end`.
- `.env.sample`: document the grid-reporter vars (`POLL_INTERVAL`,
  `EXT_DATA_URL`, `EXT_DATA_TOKEN`, `HTTP_TIMEOUT`, `HEALTH_PORT`,
  `CLIENTS_PATH`, `STATE_PATH`) — they are currently undocumented there.
- Tests service in compose switches from the Python image + pip install
  to the Node test stage (Processing `test` stage pattern:
  `npm run lint && npm run format:check && npm test`).

### 6.5 Explicit non-goals

- No MongoDB or Redis access. No `station_connections` reads.
- No change to `clients.json` format or `state.json` format — existing
  production files must work unchanged.
- No change to the `/api/ext-data/grid-power` wire contract (§4.1).
- No merging into Processing, no shared lease, no reporter-token
  verification (that remains #233/#189 territory).
- No new clients, stations, or reporting targets.

## 7. Cutover and rollback

1. Build the NestJS service alongside the Python one; run its test suite
   (ported unit tests + transformer/state-store parity tests).
2. Shadow-run: start the NestJS container with the same `clients.json`
   but a **separate** `state.json` copy and `EXT_DATA_URL` pointed at a
   sink (or the real endpoint with posting disabled by flag) for ≥ 7 days;
   compare derived `grid_state` decisions per client/tick against the
   Python service. Mismatch rate must be 0 (deterministic port).
3. Cutover: stop the Python container, start the NestJS one with the
   production mounts. First tick posts current state for every client
   (state file carries over, so no spurious posts beyond the Python
   service's last saved state).
4. Rollback: stop the NestJS container, restart the Python image.
   `clients.json`/`state.json` formats are unchanged, so rollback is a
   container swap with no data migration. Max time: one restart.

## 8. Follow-up

Implementation is tracked in the refined follow-up issue created from
#222 (see the closing comment on #222 for the link). #233 remains the
owner of any future move of the reporter route itself; this rewrite does
not depend on it and must not be blocked by it.
