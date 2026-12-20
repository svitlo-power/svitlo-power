# svitlo-power-processing

NestJS service that builds the versioned `DashboardSnapshot v1` from MongoDB and
Redis. Phase 4 of the migration runs it in **shadow mode**: it writes only to
isolated `shadow:`-prefixed Redis keys and compares its output with the legacy
Python producer, which stays authoritative.

## What it does

1. Reads buildings, stations, measurements, reporter observations and settings
   from MongoDB through Mongoose repositories.
2. Reads the cached Yasno outage schedules from the Redis `outages_schedule`
   hash.
3. Builds a `DashboardSnapshot v1` identical in shape to the legacy producer's.
4. Validates the snapshot against the published contract.
5. Publishes it to the `shadow:` key namespace under a Redis lease.
6. Compares it field by field with the production snapshot and exports parity
   metrics.

## Configuration

| Variable                                                                                                       | Default                           | Purpose                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                                                                         | `8100`                            | HTTP port (health + refresh trigger)                                                                                                                                                                                                                                                                                    |
| `METRICS_PORT`                                                                                                 | `9095`                            | Prometheus scrape port                                                                                                                                                                                                                                                                                                  |
| `MONGO_URI`                                                                                                    | `mongodb://127.0.0.1:27017`       | MongoDB connection string                                                                                                                                                                                                                                                                                               |
| `MONGO_DB`                                                                                                     | `svitlo-power`                    | MongoDB database name                                                                                                                                                                                                                                                                                                   |
| `REDIS_URI`                                                                                                    | `redis://svitlo-power-rds:6379/0` | Redis connection string                                                                                                                                                                                                                                                                                                 |
| `INTERNAL_API_TOKEN`                                                                                           | _(unset)_                         | Shared service credential for legacy callers and rollback. **Unset fails closed unless an enabled OIDC client path authenticates the request.** Legacy clients send it as a bearer token; Admin BFF calls send it in `X-Internal-Token` beside the delegated user token.                                         |
| `ADMIN_UI_OIDC_ENABLED`                                                                                        | `false`                           | Enables delegated administrator token validation. The Python Admin BFF exchanges Identity user tokens for `processing`-audience tokens and sends them with `X-Internal-Token`; Processing validates issuer, audience, expiry, signature, and the `admin-bff` client. Disabling restores legacy shared-token validation. |
| `APP_BACKEND_OIDC_ENABLED`                                                                                     | `false`                           | Enables the app-back-end service client path alongside the legacy shared token. Processing validates issuer, audience, expiry, signature, `client_id=app-back-end`, and `app-backend:processing`; the service token has no user actor. Disable to roll back to the shared token.                                 |
| `IDENTITY_ISSUER`                                                                                              | `http://127.0.0.1:8200`           | Exact OIDC issuer claim expected in delegated administrator tokens.                                                                                                                                                                                                                                                     |
| `IDENTITY_API_URL`                                                                                             | `IDENTITY_ISSUER`                 | Internal Identity Service URL used to retrieve the public JWKS.                                                                                                                                                                                                                                                         |
| `IDENTITY_PROCESSING_AUDIENCE`                                                                                 | `processing`                      | Required audience for Admin BFF and app-back-end service tokens.                                                                                                                                                                                                                          |
| `FEATURE_PROCESSING_SHADOW_MODE`                                                                               | `false`                           | Enables the shadow snapshot flow                                                                                                                                                                                                                                                                                        |
| `FEATURE_PROCESSING_PUBLISH_ENABLED`                                                                           | `false`                           | Phase 5 cutover: publish to the production snapshot keys instead of `shadow:` keys (requires shadow mode)                                                                                                                                                                                                               |
| `PROCESSING_RECONCILIATION_INTERVAL_SECONDS`                                                                   | `300`                             | Safety-net reconciliation cadence                                                                                                                                                                                                                                                                                       |
| `PROCESSING_REFRESH_COALESCE_MS`                                                                               | `500`                             | Refresh debounce window                                                                                                                                                                                                                                                                                                 |
| `PROCESSING_COMPARISON_MAX_SKEW_SECONDS`                                                                       | `120`                             | Maximum tolerated age gap between the compared snapshots                                                                                                                                                                                                                                                                |
| `PROCESSING_LEASE_TTL_SECONDS`                                                                                 | `30`                              | Snapshot lease TTL (the delivery lease uses the same value)                                                                                                                                                                                                                                                             |
| `PROCESSING_LEASE_RENEW_INTERVAL_SECONDS`                                                                      | `10`                              | Lease renewal cadence                                                                                                                                                                                                                                                                                                   |
| `TELEGRAM_TIMEOUT_MS`                                                                                          | `10000`                           | Bound on one Telegram `sendMessage` call while the Processor owns delivery                                                                                                                                                                                                                                              |
| `DEYE_REPORT_INTERVAL`                                                                                         | `300`                             | Reporter cadence used for the assumed-offline threshold                                                                                                                                                                                                                                                                 |
| `DEYE_ASSUMED_OFFLINE_REPORTS`                                                                                 | `2`                               | Missed reports before a station counts as offline                                                                                                                                                                                                                                                                       |
| `PROCESSING_LOG_LEVEL`                                                                                         | `info`                            | Pino log level                                                                                                                                                                                                                                                                                                          |
| `BOT_TIMEZONE`                                                                                                 | `utc`                             | Timezone the message templates render in, mirroring the back-end's `BOT_TIMEZONE`. An unknown value falls back to UTC.                                                                                                                                                                                                  |
| `TG_HOOK_BASE_URL`                                                                                             | _(unset)_                         | Public base URL of the back-end used to (un)register Telegram bot webhooks on bot mutations (Phase 6.2b). Unset disables webhook sync.                                                                                                                                                                                  |
| `JWT_SECRET_KEY`                                                                                               | _(unset)_                         | HS256 signing key for reporter tokens minted on user mutations (Phase 6.2b). Must match the back-end's `JWT_SECRET_KEY` so the Python verifier accepts them.                                                                                                                                                            |
| `DEYE_BASE_URL`, `DEYE_APP_ID`, `DEYE_APP_SECRET`, `DEYE_EMAIL`, `DEYE_PASSWORD`, `DEYE_SYNC_STATIONS_ON_POLL` | _(unset)_                         | Legacy env-configured Deye connection, used only to seed the default `station_connections` row when the collection is empty (Phase 6.2b follow-up). Same shared `.env` as the back-end.                                                                                                                                 |

## Message templates (Phase 6.1)

A message's `message_template`, `should_send_template`, `timeout_template` and
`template_macros` fields are **JavaScript source**, evaluated by the Processor
with [QuickJS](https://github.com/fastly/quickjs-emscripten) for every preview
and every delivery tick. They are admin-authored and therefore untrusted code.

### `template_macros`

`template_macros` is plain code (function/const declarations) prepended to every
render, so a message supplies only the three bodies:

```js
// template_macros
function label(name) {
  return `[${name}]`;
}

// should_send_template
return data.station.current.battery_soc < 20;

// timeout_template
return 300;

// message_template
return `${label(data.station.name)}: ${data.station.current.battery_soc}%`;
```

Macros are code rather than data, so they can declare functions, constants and
helpers, and every template evaluated in the same sandbox sees them. They
**cannot** shadow the generated function signatures: the host installs
`messageTemplate(stations, station, data)`, `shouldSendTemplate(…)` and
`timeoutTemplate(…)` last and non-configurably.

### The station shape is the legacy `to_dict()` contract

`station`, `data.station` and each `data.stations[]` entry carry the measurement
pair as `{ previous, current }`, and every key inside `current` / `previous` is
the **snake_case key the Python `StationData.to_dict()` emitted**, verbatim:

```
id, station_id, battery_power, battery_soc, charge_power, code,
consumption_power, discharge_power, generation_power, grid_power,
irradiate_intensity, last_update_time, msg, purchase_power, request_id,
wire_power
```

Two of those keys are load-bearing rather than cosmetic:

- `station_id` — `_add_methods` reads it to bind `get_average`,
  `get_average_all`, `get_average_minutes`, `get_assumed_state`,
  `get_estimate_discharge_time` and `get_ext_grid_state` onto the entry.
- `id` — the document id the discharge-estimate and grid-state requests take.

A station whose newest measurement is missing either key is left **without**
those methods, and a template that calls one fails with
`TypeError: not a function` rather than a parse error. The camelCase aliases
(`batterySoc`, `dischargePower`, …) are an internal summary view only and are
never handed to a template.

### Sandbox option set

Pinned in `processing/src/messages/templating/sandbox.ts` and asserted by
`test/message-sandbox.test.ts`. These are the security posture, not tuning
knobs:

| Option             | Value      | Effect                       |
| ------------------ | ---------- | ---------------------------- |
| `allowFs`          | `false`    | No filesystem access         |
| `allowFetch`       | `false`    | No network access            |
| `env`              | `{}`       | No environment variables     |
| `mountFs`          | `{}`       | No external files            |
| `nodeModules`      | `{}`       | No custom modules            |
| `executionTimeout` | `2000`     | Hard deadline per evaluation |
| `memoryLimit`      | `33554432` | 32 MiB heap                  |
| `maxStackSize`     | `1048576`  | 1 MiB stack                  |
| `maxTimeoutCount`  | `0`        | No timers installed          |
| `maxIntervalCount` | `0`        | No timers installed          |

Every evaluation runs in a **fresh runtime**, so nothing a template does
survives into the next evaluation or the next message. `console.log` / `warn` /
`error` are the only host functions installed and they only forward to the
service logger.

`executionTimeout` alone is not sufficient: a synchronous `while (true)` never
yields to the microtask queue. The runtime therefore also installs
`shouldInterruptAfterDeadline`, which QuickJS calls while the interpreter runs.

### Behaviour preserved from the Python generator

| Field                  | Behaviour                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `timeout_template`     | Truncated toward zero like Python's `int()`                                                                  |
| `should_send_template` | Missing template sends; otherwise compared case-insensitively against `true`, so a legacy `True` still sends |
| `message_template`     | Rendered as a string                                                                                         |

Failures raise with the same `Error in 'Message' template: …` /
`Error in 'Should send' template: …` / `Error in 'Send timeout' template: …`
prefix the legacy route returned as a 500.

## Generator (Phase 6.1)

`processing/src/messages/generator/` ports
`back-end/app/services/message_generator/`:

| File          | Port of                                         |
| ------------- | ----------------------------------------------- |
| `context.ts`  | `context.py`, `models.py`, `template_method.py` |
| `requests.ts` | `requests/` — the six request types             |
| `service.ts`  | `service.py`                                    |

The **Collect/Resolve two-pass flow** is preserved: render in Collect mode (which
records the requests a template makes), resolve them on the host, re-bind in
Resolve mode, render again. The control context (should-send and timeout) and the
content context (message body) are separate, so a request made only by the body
is not resolved for the control pass.

Requests cross the sandbox boundary as plain JSON, so the frozen-dataclass
hashing that deduplicated them in Python is replaced by an explicit key: the
canonical description (`get_average(station_id=1, column=…, start_date=…)`).

`get_station_data_tuple`, the `station_name` / `station_alias` localized
handling and the Deye `station_id` vs. `StationData.station_id` asymmetry in
`EstimateDischargeTimeRequest` are preserved as they are.

## Endpoints

| Route                                                                                                | Purpose                                                                                             |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `GET /health/live`                                                                                   | Liveness probe                                                                                      |
| `GET /health/ready`                                                                                  | Readiness probe (Redis + last build)                                                                |
| `GET /health`                                                                                        | Detailed health report                                                                              |
| `POST /internal/v1/snapshots/refresh`                                                                | Coalesced refresh trigger                                                                           |
| `GET /internal/v1/bots[/{id}]`                                                                       | Bots with Telegram-resolved names (Phase 6.2a admin reads)                                          |
| `GET /internal/v1/allowed-chats[/{id}]`, `/chat-requests[/{id}]`, `/chats/{id}`                      | Chats with Telegram-resolved names (Phase 6.2a)                                                     |
| `GET /internal/v1/messages[/{id}]`                                                                   | Messages with Telegram-resolved names (Phase 6.2a)                                                  |
| `POST /internal/v1/messages/preview`                                                                 | Render a message preview with QuickJS (Phase 6.1). Never sends, queues or persists.                 |
| `POST /internal/v1/messages/deliver`                                                                 | Send an already-rendered message once (Phase 6.6). Idempotent per `deliveryId`.                     |
| `GET /internal/v1/buildings[/{id}]`                                                                  | Buildings for the admin UI (Phase 6.2a)                                                             |
| `POST /internal/v1/buildings/{id}/power-logs`                                                        | Date-range power-logs query (Phase 6.2a). Cannot be served from a snapshot.                         |
| `GET /internal/v1/stations[/{id}]`                                                                   | Stations for the admin UI, with `connectionName` (Phase 6.2a)                                       |
| `GET /internal/v1/outage-schedules/regions`                                                          | Yasno regions with providers. Live fetch (Phase 6.2a)                                               |
| `GET /internal/v1/outage-schedules/providers/{region}`                                               | Yasno providers for a region. Live fetch (Phase 6.2a)                                               |
| `GET /internal/v1/outage-schedules/queues/{regionId}/{dsoId}`                                        | Yasno queue names. Live fetch (Phase 6.2a)                                                          |
| `GET /internal/v1/outage-schedules/schedule/{queue}`                                                 | Cached schedule for a queue, from the Redis hash (Phase 6.2a)                                       |
| `POST /internal/v1/ext-data/query`, `GET /internal/v1/ext-data/{id}`                                 | Paginated ext-data query + single record (Phase 6.2a)                                               |
| `GET /internal/v1/ext-devices[/{id}]`                                                                | Reporting devices with latest grid state (Phase 6.2a)                                               |
| `GET /internal/v1/users[/{id}]`, `/users/{id}/login-history`                                         | Domain users (Phase 6.2a admin shape; login history stays Phase 6.0)                                |
| `GET /internal/v1/push-topics[/{key}]`                                                               | Push topics with subscriber counts (Phase 6.2a)                                                     |
| `GET /internal/v1/station-connections[/{id}]`                                                        | Deye connections (Phase 6.0)                                                                        |
| `POST /internal/v1/stations/{id}/sync`                                                               | Sync one station's Deye connection now (Phase 6.3b). `{id}` is the Mongo `_id`.                     |
| `POST /internal/v1/buildings/summary`, `GET /internal/v1/buildings/with-summary`                     | Live building summaries (6.2a follow-up)                                                            |
| `POST /internal/v1/stations-data/query`, `GET /internal/v1/stations-data/{id}`                       | Downsampled series + station details (6.2a follow-up)                                               |
| `POST /internal/v1/messages/get-channel`                                                             | Live channel-title resolution for the message editor (6.2a follow-up)                               |
| `GET /internal/v1/push-topics/enabled`                                                               | Enabled topics in the public shape (public route + app-back-end)                                    |
| `POST /internal/v1/push-devices/register\|current\|subscriptions\|unregister`                        | Push-device registration surface for the app-back-end (replaces back-end `/internal/v1/app/push/*`) |
| `GET /internal/v1/lookups/{name}`                                                                    | Admin dropdown value/text pairs (6.2a follow-up)                                                    |
| `GET /internal/v1/push-devices`                                                                      | Registered push devices for the admin UI (6.2a follow-up)                                           |
| `GET /internal/v1/visits/stats`                                                                      | Today's visit counters (6.2a follow-up)                                                             |
| `GET /internal/v1/users/by-name/{name}`                                                              | Active user by name for the auth profile read (6.2a follow-up)                                      |
| `POST\|PUT\|DELETE /internal/v1/buildings[/{id}]`                                                    | Building mutations with audit diffs (Phase 6.2b)                                                    |
| `PATCH /internal/v1/stations/{id}`                                                                   | Station save with SOC-override normalization (Phase 6.2b)                                           |
| `PUT /internal/v1/settings/{key}`, `POST /internal/v1/settings/bulk`                                 | Setting writes; read-only keys answer 409 (Phase 6.2b)                                              |
| `PUT /internal/v1/dashboard-config`                                                                  | Dashboard config save over its backing settings (Phase 6.2b)                                        |
| `POST\|PUT\|DELETE /internal/v1/bots[/{id}]`                                                         | Bot mutations incl. Telegram webhook sync (Phase 6.2b)                                              |
| `POST\|PUT\|DELETE /internal/v1/users[/{id}]`, `POST\|DELETE /internal/v1/users/{id}/reporter-token` | User mutations; reporter JWTs minted here (Phase 6.2b)                                              |
| `POST\|DELETE /internal/v1/allowed-chats[/{id}]`, `PATCH\|DELETE /internal/v1/chat-requests/{id}`    | Chat approve/reject/disallow surface (Phase 6.2b)                                                   |
| `POST\|PUT\|DELETE /internal/v1/messages[/{id}]`, `PATCH /internal/v1/messages/{id}/state`           | Message mutations; `migrated` recomputed via preview (Phase 6.2b)                                   |
| `PATCH /internal/v1/push-topics/{key}`                                                               | Push-topic state toggle (Phase 6.2b)                                                                |
| `POST\|DELETE /internal/v1/ext-data[/{id}]`                                                          | Admin ext-data create/delete (Phase 6.2b)                                                           |
| `POST /internal/v1/ext-data/grid-power`                                                              | Reporter grid-power insert (Phase 6.2b follow-up; back-end keeps the JWT check)                     |
| `POST /internal/v1/ext-devices/ping`                                                                 | ESP32 ping: device upsert + grid-state transition (Phase 6.2b follow-up)                            |
| `POST /internal/v1/chats/incoming`                                                                   | Telegram callback outcome + chat-request insert (Phase 6.2b follow-up)                              |
| `PATCH /internal/v1/messages/{id}/last-sent`                                                         | Delivery `last_sent_time` stamp (Phase 6.2b follow-up)                                              |
| `POST /internal/v1/visits/add`                                                                       | Visit counter increment (Phase 6.2b follow-up)                                                      |
| `POST /internal/v1/push-devices/invalid-tokens`                                                      | Purge FCM-rejected devices (Phase 6.2b follow-up)                                                   |
| `POST\|PUT\|DELETE /internal/v1/station-connections[/{id}]`                                          | Deye connection CRUD; secrets Fernet-encrypted (Phase 6.2b)                                         |
| `DELETE /internal/v1/push-devices/{id}`                                                              | Admin push-device delete (Phase 6.2b)                                                               |

The full surface is published in
[`contracts/processing-api.v1.openapi.json`](./contracts/processing-api.v1.openapi.json).

## Refresh triggers

Snapshots are rebuilt from three sources, all of which fold into one build
through `RefreshCoordinator`:

| Source                        | Mechanism                                                          |
| ----------------------------- | ------------------------------------------------------------------ |
| BFF cache miss / admin action | `POST /internal/v1/snapshots/refresh`                              |
| In-process mutation or job    | `RefreshCoordinator.request()` called directly                     |
| Safety net                    | Reconciliation cron (`PROCESSING_RECONCILIATION_INTERVAL_SECONDS`) |

The mutation path calls `RefreshCoordinator.request()` directly, exactly as
the legacy back-end called `refresh_and_publish()` inline. The transitional
Redis pub/sub hop that carried these hints while the mutation and the rebuild
lived in different processes was deleted in Phase 6.2c (#225) — it is not
migrated onto a general event bus. Requests are fire and forget and bursts
are coalesced, so a failed rebuild cannot fail an admin write; the
reconciliation cron still converges the snapshot.

## Shadow isolation

Every key the service writes is derived from the `shadow:` prefix:

```
shadow:cache:dashboard:v1:global
shadow:cache:dashboard:v1:invalidations
shadow:lock:processing:dashboard:v1
shadow:meta:dashboard:epoch
shadow:meta:dashboard:version:next
shadow:meta:dashboard:version
```

The production snapshot key is only ever read, for comparison. The legacy
producer keeps publishing to the production keys until the Phase 5 cutover.

### Phase 5 cutover

Setting `FEATURE_PROCESSING_PUBLISH_ENABLED=true` (with shadow mode still on)
switches the destination from the `shadow:` namespace to the production keys:

```
cache:dashboard:v1:global
cache:dashboard:v1:invalidations
lock:processing:dashboard:v1
meta:dashboard:epoch
meta:dashboard:version:next
meta:dashboard:version
```

The write is the same Lua script the legacy producer uses — lease fencing plus
compare-and-set on `(epoch, committed version)` — so exactly one producer can
ever write. Rollback is the reverse: set the flag back to `false`, let the
processor release the lease, then re-enable
`FEATURE_DASHBOARD_SNAPSHOT_PUBLISH` on the legacy back-end.

The service is a read-only MongoDB consumer: `autoIndex` and `autoCreate` are
disabled, so the indexes declared on the shared schemas are never built against
the Python-owned collections.

## Metrics

The `dashboard_snapshot_*` and `dashboard_refresh_*` metric names are shared
with the legacy Python producer, so every panel and alert must filter on
`job="svitlo-power-processing"` until the cutover. The shadow-only metrics carry
a `processing_shadow_` prefix and never collide:

| Metric                                                          | Type      | Purpose                                                                                   |
| --------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------- |
| `processing_shadow_parity_rate`                                 | Gauge     | Field-level parity vs production                                                          |
| `processing_shadow_mismatch_total`                              | Counter   | Mismatches by `section`/`field`                                                           |
| `processing_shadow_comparisons_total`                           | Counter   | Comparisons by outcome                                                                    |
| `processing_shadow_comparison_skew_seconds`                     | Gauge     | Age gap between the compared snapshots                                                    |
| `processing_shadow_last_comparison_timestamp_seconds`           | Gauge     | Unix time of the last completed comparison, or of process start while shadow mode is on   |
| `processing_shadow_mode_enabled`                                | Gauge     | 1 when shadow mode is on for this instance                                                |
| `processing_shadow_lease_held`                                  | Gauge     | 1 while this instance holds the shadow lease                                              |
| `processing_publish_enabled`                                    | Gauge     | 1 when this instance publishes to the production snapshot keys                            |
| `processing_refresh_notifications_total`                        | Counter   | "Data changed" notifications received, by `reason`                                        |
| `processing_refresh_notification_errors_total`                  | Counter   | Notifications whose rebuild failed, by `reason`                                           |
| `processing_refresh_acknowledged_version`                       | Gauge     | Snapshot version that acknowledged the last notification                                  |
| `processing_refresh_acknowledged_timestamp_seconds`             | Gauge     | Unix time of the last acknowledged notification                                           |
| `processing_lease_acquired_total`                               | Counter   | Lease acquisitions                                                                        |
| `processing_lease_lost_total`                                   | Counter   | Lease losses                                                                              |
| `processing_job_executions_total`                               | Counter   | Scheduled job outcomes                                                                    |
| `processor_capability_message_delivery_total`                   | Counter   | Deliveries by `sent`/`failed`/`duplicate`                                                 |
| `processor_capability_message_delivery_duration_seconds`        | Histogram | Time spent handling one delivery request                                                  |
| `processor_capability_message_delivery_cutover_status`          | Gauge     | 1 when the Processor owns delivery, 0 while the back-end does                             |
| `processor_capability_message_delivery_lease_held`              | Gauge     | 1 while this instance holds the delivery lease                                            |
| `processor_capability_ping_check_duration_seconds`              | Histogram | Time spent running one ext-device ping check tick                                         |
| `processor_capability_ping_check_errors_total`                  | Counter   | Ping check ticks that failed, by `error_type`                                             |
| `processor_capability_ping_check_cutover_status`                | Gauge     | 1 when the Processor owns the ping check, 0 while the back-end does                       |
| `processor_capability_ping_check_lease_held`                    | Gauge     | 1 while this instance holds the ping check lease                                          |
| `processor_capability_ping_check_broadcasts_total`              | Counter   | `ext_data_updated` events published by the ping check                                     |
| `processor_capability_ping_check_shadow_total`                  | Counter   | Shadow ping check comparisons by outcome                                                  |
| `processor_capability_ping_check_shadow_mismatches_total`       | Counter   | Users whose derived state disagreed with the legacy `ext_data` row                        |
| `processor_capability_ping_check_shadow_comparable`             | Gauge     | 1 when the last shadow tick compared at least one user against a stored baseline, else 0  |
| `processor_capability_ping_check_shadow_last_timestamp_seconds` | Gauge     | Unix time of the last completed shadow comparison, absent until the first one             |
| `processor_capability_station_sync_duration_seconds`            | Histogram | Time spent running one station sync                                                       |
| `processor_capability_station_sync_errors_total`                | Counter   | Station sync runs that failed, by `error_type`                                            |
| `processor_capability_station_sync_cutover_status`              | Gauge     | 1 when the Processor owns station sync, 0 while the back-end does                         |
| `processor_capability_station_sync_stations_total`              | Counter   | Stations written by station sync, by `inserted`/`updated`/`failed`                        |
| `processor_capability_outage_schedule_fetch_duration_seconds`   | Histogram | Time spent running one outage schedule fetch tick                                         |
| `processor_capability_outage_schedule_fetch_errors_total`       | Counter   | Outage schedule fetch ticks that failed, by `error_type`                                  |
| `processor_capability_outage_schedule_fetch_cutover_status`     | Gauge     | 1 when the Processor owns the outage schedule fetch, 0 while the back-end does            |
| `processor_capability_outage_schedule_fetch_runs_total`         | Counter   | Outage schedule fetch ticks by `updated`/`disabled`/`unconfigured`/`unavailable`/`failed` |
| `processor_capability_outage_schedule_fetch_lease_held`         | Gauge     | 1 while this instance holds the outage schedule fetch lease                               |

`processing_shadow_parity_rate` has no numeric value until the first comparison
completes, and is set back to `NaN` whenever a comparison is skipped (no
baseline yet, the two snapshots are further apart than
`PROCESSING_COMPARISON_MAX_SKEW_SECONDS`, or the cutover is done and Processing
owns the production key). `0` therefore only ever means a real 0% parity, so a
`parity < X` alert cannot fire on a skipped comparison; use
`processing_shadow_last_comparison_timestamp_seconds` to tell "stale" from
"healthy". After the cutover the comparison is always skipped, so parity and the
parity/staleness alerts are meaningless.

Two alerts watch this: `processing-shadow-parity-stale` fires when the lease
holder has not completed a comparison for 15 minutes, and `processing-down`
fires when the target cannot be scraped. The freshness rule is scoped to
instances that are supposed to compare (`processing_shadow_mode_enabled` and
`processing_shadow_lease_held`), so a standby replica or a shadow-mode-off
deployment stays quiet.

## Phase 6 foundation (6.0)

Phase 6 moves the remaining capabilities into this service, one at a time. 6.0
lands the shared groundwork so each capability issue is a port plus a cutover
rather than an infrastructure project. **Nothing here is cut over**: no route
below replaces a legacy back-end route, and no scheduled job changes owner.

### What 6.0 adds

| Area                                                        | Location                                             |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| Mongoose schemas for every Phase 6 collection               | `shared/typescript/src/schemas`                      |
| Beanie `Link` / `PydanticObjectId` relation types           | `shared/typescript/src/schemas/relations.ts`         |
| `resolveLinkId` / `resolveLinkIds` for Beanie `Link` fields | `shared/typescript/src/link-id.ts`                   |
| `SecretCipher`, Fernet-compatible with the Python back-end  | `shared/typescript/src/secret-cipher.ts`             |
| Paging/sorting/filter DTOs and the legacy query builder     | `shared/typescript/src/query.ts`, `query-builder.ts` |
| Repositories mirroring the Python interfaces                | `src/database/repositories`                          |
| Phase 6 capability flags                                    | `src/config/processing.config.ts`                    |
| Published internal contract                                 | `contracts/processing-api.v1.openapi.json`           |

### `INTERNAL_API_TOKEN`

Required on every `/internal/**` route, and **fails closed with `401` when
unset** — the service never falls back to allowing unauthenticated writes. The
same shared value is used by `app-back-end` and by the Python back-end's
`app.clients.ProcessingClient`.

Note the asymmetry the proxy client must preserve: this service answers `401`
for a missing token, while the Python back-end's own
`require_internal_token` answers **`503`** when _it_ has no token configured.
`ProcessingClient` raises distinct errors for the two so a misconfiguration is
not reported as an authentication failure.

### Feature flags

All services read the **same shared `.env`**, so each flag is a single
deployment-wide value with no per-service override. Polarity is deliberately
**not** uniform, and `readCapabilityFlags` encodes it rather than assuming one
convention:

| Flag                                       | Processor takes ownership when       |
| ------------------------------------------ | ------------------------------------ |
| `FEATURE_MESSAGE_PREVIEW_PROCESSING`       | on (preview is request-driven)       |
| `FEATURE_ADMIN_CRUD_PROCESSING`            | on                                   |
| `FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING` | on                                   |
| `FEATURE_DEYE_POLLING_PROCESSING`          | on                                   |
| `FEATURE_PING_CHECK_PROCESSING`            | on                                   |
| `FEATURE_CLEANUP_PROCESSING`               | **off** (the legacy job is inverted) |
| `FEATURE_MESSAGE_DELIVERY_PROCESSING`      | on (the back-end hands over)         |

The cleanup gate is corrected in the Python job by 6.4. Until then "flag off"
does **not** restore the legacy cleanup job, so the rollback for that capability
is a redeploy, not a flag change.

`FEATURE_MESSAGE_PREVIEW_PROCESSING` gates the back-end preview proxy only. The
legacy generator is request-driven and has no job to disable, so a flag flip is
a complete rollback with no deploy.

### Message delivery (6.6)

`FEATURE_MESSAGE_DELIVERY_PROCESSING` picks the delivery owner. Both ticks run
every 60 s and both render; the flag decides which set each side handles:

| Flag | Back-end tick (`migrated=false`) | Processor tick (`migrated=true`) |
| ---- | -------------------------------- | -------------------------------- |
| off  | renders and sends in-process     | idle                             |
| on   | renders and hands over           | renders and sends                |

The partition is per message, not per deployment: the back-end loads
`get_messages(migrated=False)` and the Processor's job loads
`getMessages(migrated=true)`, so exactly one sender is live for any given
message either way. Gating a tick on the flag instead would turn that side off
altogether rather than switch owners.

Both sides render with their own engine — Jinja2 in the back-end, the ported
QuickJS generator here — and both deliver through the same
`POST /internal/v1/messages/deliver` path, which claims a `delivery_id`, sends
and records. Nothing is rendered on the delivery path itself, so preview (6.1)
cannot diverge from delivery.

The Processor's tick is fenced by `MESSAGE_DELIVERY_LEASE_KEY`, a lease
separate from the snapshot one: a slow Telegram call must not block snapshot
builds, and a snapshot rebuild must not delay delivery. The tick renews that
lease for its own duration and stops renewing when it ends, so an idle instance
does not keep a lease alive. Delivery is idempotent per `delivery_id`, so a
lease transfer mid-tick cannot double-send.

### Ping check (6.5)

`FEATURE_PING_CHECK_PROCESSING` picks the owner of the scheduled ext-device
check. The device-facing `POST /api/ext-device/ping` route never moves: it is a
reporter/client contract, not an admin capability.

| `FEATURE_PING_CHECK_PROCESSING` | `FEATURE_PROCESSING_SHADOW_MODE` | Behaviour                                         |
| ------------------------------- | -------------------------------- | ------------------------------------------------- |
| off                             | off                              | the back-end writes; this tick is inert           |
| on                              | off                              | the Processor writes; the legacy job is gated off |
| on                              | on                               | **shadow**: derives and compares, writes nothing  |

The port keeps the legacy rules exactly, including the ones that look
surprising, because a "fixed" comparison would show up as a shadow mismatch and
block the cutover: devices with no user are skipped with a warning, a naive
`updated_at` is read as UTC, a user is grid-on when any device reported inside
120 s, and a row plus an `ext_data_updated` broadcast happen only when the state
actually changes. A device with no `updated_at` fails the tick, as the Python
subtraction does, rather than silently reading as offline.

The tick is fenced by `PING_CHECK_LEASE_KEY`, a third lease separate from the
snapshot and delivery ones: a slow Mongo read must not stall dashboard builds.
The tick renews that lease only for its own duration (`startScoped()` /
`stopRenewing()`), so an idle replica does not keep a lease alive.

A grid-state change alters `isGridAvailable` in the dashboard snapshot, so the
tick rebuilds it through the same coalescing `RefreshCoordinator` the HTTP
trigger uses — exactly as the legacy job's inline `refresh_and_publish()` did.
The rebuild is fire-and-forget: a failed rebuild is recorded but never fails the
tick, and a standby's `no-lease` result is not counted as an error.

### Station sync and outage schedule fetch (6.3b)

Two cadence jobs move here, each behind its own flag. There is no shadow
mode for either: the flag flip is the cutover, and flipping it back hands
the job to the legacy back-end on its next tick. Unset means `false`, so the
back-end owns both jobs until each flag is explicitly handed over.

| Job                   | Flag                                       | Cadence         | Lease                 |
| --------------------- | ------------------------------------------ | --------------- | --------------------- |
| Station sync          | `FEATURE_DEYE_POLLING_PROCESSING`          | every 3 hours   | Deye polling lease    |
| Outage schedule fetch | `FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING` | every 5 minutes | outage schedule lease |

**Station sync** ports `StationsService.sync_stations` +
`StationsRepository.add_station`: for each connection **not** flagged
`sync_stations_on_poll`, list its Deye stations and upsert them (new stations
get `order = max(order) + 1`; known stations refresh only `connection_status`,
`grid_interconnection_type`, `last_update_time` and `connection_id`).
Connections flagged `sync_stations_on_poll` are synced by the polling tick
instead, so this job must not touch them. It shares the Deye polling lease:
sync and polling are two halves of one capability and must never run
concurrently against the same connection.

`POST /internal/v1/stations/{id}/sync` syncs one station's connection on
demand and returns the station as stored. `{id}` is the station's Mongo
`_id` — the id every other station route uses, not the Deye `station_id`.

**Outage schedule fetch** ports `update_outages_schedule` whole, including
the region/DSO resolution: it reads the three
`dashboard_outages_schedule_*` settings, falls back to the legacy Kyiv (25) /
Yasno (902) ids when the configured value is a name, rewrites a name-valued
setting to the numeric id (persisting `setting_type = "number"`), and returns
early when the schedule is disabled. It then fetches the Yasno schedule and
writes the same Redis `outages_schedule` hash (one JSON `UnitSchedule` per
queue field) the snapshot builder and every consumer read, broadcasts
`outages_updated`, and rebuilds the snapshot. The Yasno client itself lives
in `@svitlo-power/shared-typescript` (`src/outages-schedule`), ported with
its Python unit tests.

Both jobs rebuild the dashboard snapshot through `RefreshCoordinator` after
writing, exactly as the legacy inline `refresh_and_publish()` did. The
rebuild is fire-and-forget: a failed rebuild is recorded but never fails the
tick.

### Shadow freshness

`processor_capability_ping_check_shadow_comparable` is the signal the 7-day
acceptance gate is alerted on: it is `1` only when the last shadow tick compared
at least one user against a stored baseline. The
`..._shadow_last_timestamp_seconds` series is written for `no-baseline` ticks
too, so on its own it cannot tell a working comparison from one that never had a
baseline to measure. Alert on
`processor_capability_ping_check_shadow_comparable == 0` (or its absence) to
catch a shadow that has never produced a comparable sample.

### Delivery channels

Delivery is not Telegram-specific, so the sender sits behind a narrow seam:

| Piece                   | Role                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `MessageSender`         | `send(target, content)` — resolves on success, throws on failure. No repository or credential lookup.        |
| `MessageTarget`         | A channel-specific, self-contained destination. Telegram carries `botToken` + `chatId`; push carries tokens. |
| `MessageSenderRegistry` | Resolves a sender by `MessageChannel`. Fails loudly for an unregistered channel rather than defaulting.      |
| `MESSAGE_SENDERS`       | The provider array the registry is built from. Adding push is one entry here.                                |

`MessageDeliveryService` asks the registry for `"telegram"` and never names a
sender, so a second channel — push with the same generated content — is a new
`MessageSender` implementation plus a `MESSAGE_SENDERS` entry, with no change to
the delivery path. `test/message-sender.test.ts` pins that contract.

`message_deliveries` is the dedup ledger and `delivery_id` is
`sha256(template_id|recipient_id|scheduled_at_iso|params_json)[:16]`, computed
by whichever side owns the message — the back-end for the ones it hands over,
`computeDeliveryId` here for the ones this service renders. Both implement the
same algorithm, and `test/message-delivery-id.test.ts` pins the vectors against
the Python output, so a drift cannot make one tick look like two deliveries.
The id comes from the message identity plus the tick, never from the rendered
content, so a re-render of the same tick dedups. A forced retry answers `200`
with `status: duplicate` instead of sending again, and the record survives a
Redis flush. `last_sent_time` is stamped on a successful send only, so a
rollback to the legacy in-process send does not re-send the same tick.

A `failed` row is **not** terminal: `claim` re-opens it, so a transient Telegram
outage or a temporarily token-less bot is retried on the next tick instead of
being silently dropped. The `attempts` counter is what bounds that, and a
duplicate whose row is still `pending` reports the caller's own clock rather
than the claim time, so a message that never went out cannot get a
`last_sent_time`.

### Model relations

The Beanie models distinguish two kinds of cross-collection reference, and the
distinction is load-bearing:

| Python             | Stored as                                                            | Resolved?      |
| ------------------ | -------------------------------------------------------------------- | -------------- |
| `Link[Model]`      | DBRef (`{ $ref, $id }`), or a bare ObjectId after `fetch_links=True` | yes, by Beanie |
| `PydanticObjectId` | bare ObjectId                                                        | never          |

Both are typed in `relations.ts` — `BeanieLink<T, Collection>` carries the target
collection in the type, and `ObjectIdRef` is a plain id. `resolveLinkId` accepts
every shape the driver can produce, so the types describe intent while the
runtime stays permissive.

`test/relations.test.ts` parses `shared/python/shared/models` and fails when a
relation is added or removed on either side, so the two cannot drift.

### Index ownership

`autoIndex` and `autoCreate` stay off. The collections belong to the Python
back-end, which owns every index — including the `delivery_id` unique index
that 6.6 relies on — until Phase 9. Schemas document indexes in comments but do
not declare them.

### Contract

`contracts/processing-api.v1.openapi.json` is generated from the DTOs and
controllers, so a DTO change is a contract change. Regenerate after an
intentional change and update the back-end proxy client in the same PR:

```bash
npm run contract:update -w svitlo-power-processing
```

`test/openapi-contract.test.ts` fails when the committed file no longer matches
what the service serves.

### Admin reads (6.2a, #217)

The admin read paths moved behind this API one resource at a time. The
back-end keeps the admin JWT check and forwards to `/internal/v1` when the
resource's flag is on; the payloads mirror the legacy admin responses
(Telegram-resolved bot/chat/channel names with the legacy
`"Invalid … identifier"` fallbacks, station `connectionName`, ext-device
`gridState`, push-topic `subscribers`, user `hasApiKey`), so the admin UI
cannot observe the cutover. The legacy flag-off path may still return the
stored `apiKey`; Identity-backed reads never return the token itself.

| Resource            | Flag                                         | Legacy route(s) served through Processing when on                                                      |
| ------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Buildings           | `FEATURE_BUILDINGS_VIA_PROCESSING`           | `GET /api/dashboard/buildings[/{id}]`                                                                  |
| Power logs          | `FEATURE_POWER_LOGS_VIA_PROCESSING`          | `POST /api/dashboard/buildings/{id}/power-logs` (and alias)                                            |
| Stations            | `FEATURE_STATIONS_VIA_PROCESSING`            | `POST /api/stations/stations`                                                                          |
| Outage schedules    | `FEATURE_OUTAGE_SCHEDULES_VIA_PROCESSING`    | `GET /api/outagesSchedule/regions                                                                      | providers/{region} | queues/{region}/{dso} | outagesSchedule/{queue}` |
| Users               | `FEATURE_USERS_VIA_PROCESSING`               | `POST /api/users/users` (acting admin still filtered out)                                              |
| Bots                | `FEATURE_BOTS_VIA_PROCESSING`                | `GET /api/bots`                                                                                        |
| Chats               | `FEATURE_CHATS_VIA_PROCESSING`               | `POST /api/chats/allowedChats`, `POST /api/chats/chatRequests`                                         |
| Messages            | `FEATURE_MESSAGES_VIA_PROCESSING`            | `GET /api/messages/messages`, `GET /api/messages/message/{id}`, `POST /api/messages/getChannel`        |
| Ext data            | `FEATURE_EXT_DATA_VIA_PROCESSING`            | `POST /api/ext-data/list`, `GET /api/ext-data/{id}` (reads only)                                       |
| Ext devices         | `FEATURE_EXT_DEVICES_VIA_PROCESSING`         | `GET /api/ext-device`                                                                                  |
| Push topics         | `FEATURE_PUSH_TOPICS_VIA_PROCESSING`         | `GET /api/push/topics/all` (admin list only)                                                           |
| Settings            | `FEATURE_SETTINGS_VIA_PROCESSING`            | `GET /api/settings`, `GET /api/settings/{key}` (reads only)                                            |
| Dashboard config    | `FEATURE_DASHBOARD_CONFIG_VIA_PROCESSING`    | `GET /api/dashboard/config`, `GET /api/buildings/dashboardConfig`                                      |
| Building summaries  | `FEATURE_BUILDING_SUMMARIES_VIA_PROCESSING`  | `POST /api/dashboard/buildings/summary`, `GET /api/buildings/buildings`                                |
| Stations data       | `FEATURE_STATIONS_DATA_VIA_PROCESSING`       | `POST /api/stationsData/stationsData`, `POST /api/stationsData/stationDetails/{id}`                    |
| Station connections | `FEATURE_STATION_CONNECTIONS_VIA_PROCESSING` | `GET /api/station-connections` (secrets stripped by the route response model)                          |
| Lookups             | `FEATURE_LOOKUPS_VIA_PROCESSING`             | `GET /api/lookup/{name}` (legacy 500s on building/message/unknown names; Processing answers correctly) |
| Push devices        | `FEATURE_PUSH_DEVICES_VIA_PROCESSING`        | `GET /api/push/devices` (admin list only)                                                              |
| Login history       | `FEATURE_LOGIN_HISTORY_VIA_PROCESSING`       | `GET /api/users/login-history/{id}`                                                                    |
| Visit stats         | `FEATURE_VISIT_STATS_VIA_PROCESSING`         | `GET /api/visit/stats` (the `POST /api/visit/add` write stays)                                         |
| Auth profile        | `FEATURE_AUTH_PROFILE_VIA_PROCESSING`        | `GET /api/auth/profile` (read only; identity itself is Phase 7)                                        |

All flags default off: the back-end reads MongoDB directly, exactly as
before 6.2a. **Rollback is a flag flip** (`FEATURE_<RESOURCE>_VIA_PROCESSING=false` +
back-end restart) — no deploy, well under the 2-minute budget. A Processing
  failure surfaces as `502`/`503` from the proxy; it never silently falls back
  to MongoDB, so a broken cutover stays visible.

Writes moved in 6.2b (see the next section), including the reporter
contracts (`POST /api/ext-data/grid-power`, `POST /api/ext-device/ping` —
the back-end keeps the reporter JWT check and proxies the insert) and the
public push device routes. The legacy MongoDB read code stays in place as
the rollback path until each resource's cutover is verified in production;
removing it is the 6.2b exit condition, not part of this issue.

With the follow-up above, every DB-backed **read** route has a Processing
endpoint behind a flag — including `POST /api/messages/getChannel` (a live
Telegram `getChat`, proxied behind `FEATURE_MESSAGES_VIA_PROCESSING`; the
legacy route never actually resolved a name because its sync handler called
the async `get_chat_info` without awaiting, so Processing returning the real
title is a documented deviation) and the public `GET /api/push/topics`. The
app-back-end no longer calls the back-end at all: its internal client targets
Processing directly (reads, push-device mutations, snapshot refresh), and the
back-end's `/internal/v1/app` surface is deleted. What still hits MongoDB
directly in the back-end is the identity flows (login/refresh/password —
Phase 7). Removing the legacy read/write code entirely is the 6.2b exit
condition.

### Admin mutations (6.2b, #218)

Every admin mutation moved behind this API one resource at a time, reusing
the per-resource read flags from 6.2a (`FEATURE_<RESOURCE>_VIA_PROCESSING`):
with the flag on, the back-end proxies the write to `/internal/v1` and keeps
its SSE broadcasts; with it off, the legacy
MongoDB write path answers exactly as before. **Rollback is the same flag
flip as for reads** — the legacy write code is deliberately retained until
the 6.2b exit condition (deleting it is a later cleanup, not part of this
issue).

| Resource            | Flag                                         | Legacy route(s) served through Processing when on                                                                                                                                                                                                         |
| ------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buildings           | `FEATURE_BUILDINGS_VIA_PROCESSING`           | `POST/PUT/DELETE /api/dashboard/buildings[/{id}]`                                                                                                                                                                                                         |
| Stations            | `FEATURE_STATIONS_VIA_PROCESSING`            | `PUT /api/stations/save`                                                                                                                                                                                                                                  |
| Settings            | `FEATURE_SETTINGS_VIA_PROCESSING`            | `PUT /api/settings/{key}`, `POST /api/settings/bulk`                                                                                                                                                                                                      |
| Dashboard config    | `FEATURE_DASHBOARD_CONFIG_VIA_PROCESSING`    | `PUT /api/dashboard/config`                                                                                                                                                                                                                               |
| Bots                | `FEATURE_BOTS_VIA_PROCESSING`                | `POST/PUT /api/bots[/save]`, `DELETE /api/bots/{id}` (new)                                                                                                                                                                                                |
| Users               | `FEATURE_USERS_VIA_PROCESSING`               | `PUT /api/users/save` (upsert split into POST/PUT), `DELETE /api/users/{id}`, token generate/delete                                                                                                                                                       |
| Chats               | `FEATURE_CHATS_VIA_PROCESSING`               | approve/reject/disallow under `/api/chats`                                                                                                                                                                                                                |
| Messages            | `FEATURE_MESSAGES_VIA_PROCESSING`            | `POST/PUT /api/messages`, state patch, `DELETE /api/messages/{id}` (new)                                                                                                                                                                                  |
| Push topics         | `FEATURE_PUSH_TOPICS_VIA_PROCESSING`         | `PATCH /api/push/topics/{key}/state`                                                                                                                                                                                                                      |
| Ext data            | `FEATURE_EXT_DATA_VIA_PROCESSING`            | `POST /api/ext-data/create`, `DELETE /api/ext-data/delete/{id}`, reporter `POST /api/ext-data/grid-power`                                                                                                                                                 |
| Station connections | `FEATURE_STATION_CONNECTIONS_VIA_PROCESSING` | `POST/PUT/DELETE /api/station-connections[/{id}]`                                                                                                                                                                                                         |
| Push devices        | `FEATURE_PUSH_DEVICES_VIA_PROCESSING`        | `DELETE /api/push/devices/{id}` (admin delete) **and** the public app routes `POST /api/push/devices[/current\|/subscriptions\|/unregister]` — one flag moves both surfaces, so a Processing register bug breaks app registration, not just admin deletes |

**Audit log.** Every proxied mutation appends one row to the `audit_log`
MongoDB **timeseries** collection (`timestamp` time field, `resource` meta
field, second granularity): `actor_sub`, `action`, `resource`,
`resource_id`, `timestamp`, `request_id` and `changes[]`. Each change is
`{field, prev, next, type}` with the type of the new value
(`string`/`number`/`boolean`/`date`/`object`/`array`/`null`); only fields
that actually changed are recorded. Secret fields (tokens, passwords, API
keys, app secrets) are recorded as `prev = next = "changed"` — values are
never stored (redaction applies at every nesting level). Ordering is
mutate → audit → ack: an audit failure fails the request with a dedicated
`503` + `audit_failed: true` (the write has already landed — the proxy
forwards it as "saved but not audited; do not retry blindly", since a
retried POST would duplicate the document). So for single-resource
mutations, a missing audit row **with a successful response** means the
mutation did not happen; a crash inside the mutate → audit window can
still land a write with no row, which the 503 (or a dropped connection)
signals. Bulk settings write then audit per key inside the loop (one row
per updated key), so a mid-loop failure leaves earlier keys written
**and** audited while the request still fails; dashboard-config
pre-validates every key before writing, then writes one combined row
with `<settingKey>.value` fields — a transport failure mid-write is the
documented mutate → audit → ack window. Chat approve/disallow are
two-write moves (create + delete, no transaction — the deployment is not
a replica set): a crash between them leaves the chat in both collections
while the audit row claims a completed move; the create-first order makes
the torn state a duplicate, never a loss. Bot webhook (un)registration
runs after the audit row and its failures are **not** audited (legacy
swallows them too); a failed sync logs a greppable
`WEBHOOK_SYNC_FAILED` error line instead. Retention is manual: no TTL is
declared, so `audit_log` grows until an operator prunes it.
Two intentional divergences from legacy crashes: building report-user ids
that do not resolve to an active user are dropped (legacy stored `None`
entries and 500'd in Beanie's encoder; an empty list stores `[]` instead of
legacy's read-breaking `None`), and a message whose bot does not exist
stores `bot: null` exactly like legacy (a missing station still answers
404 instead of legacy's 500). One intentional divergence from legacy
success: creating a user whose name an _inactive_ user holds answers 409
(legacy's active-only duplicate check silently created a second account).
Reporter-token generate/delete for an unknown user answer a clean `404`
where legacy raised `ValueError` → `500`.

> The collection is created automatically as timeseries on the first audit
> write (`AuditLogRepository.ensureCollection`): the connection runs with
> `autoCreate: false`, so without the explicit `createCollection` the first
> insert would implicitly create a plain collection.

The back-end forwards the acting admin as `X-Actor-Sub` (the JWT `sub`) and
the correlation id as `X-Request-Id` (inbound header or a fresh UUID); the
Processing guard attributes the audit row from those headers. Trust model:
the headers are taken verbatim — anyone holding the shared
`INTERNAL_API_TOKEN` can forge any actor, so the audit log proves _which
token_ acted, with the back-end trusted to forward the real `sub` from its
verified JWT. Per-admin attribution is only as strong as that trust. Error policy
is clean rather than legacy-compatible: unknown ids answer `404`, read-only
settings / duplicate user names / in-use station connections answer `409`,
and the proxy passes status and detail through. Side-effects that belong to
the back-end stay there: SSE broadcasts (`buildings_updated`,
`dashboard_config_updated`, `ext_data_updated`, `chats_updated`,
`messages_updated`). The snapshot rebuild is in-process since 6.2c (#225):
mutations that feed the snapshot (`buildings-change`, `station-change`,
`config-change`, `settings-change`) request one through
`RefreshCoordinator` after the audit row lands. Bot webhook
(un)registration moved into Processing (`TG_HOOK_BASE_URL`); reporter JWTs
are minted here with `JWT_SECRET_KEY`, byte-compatible with the Python
verifier.

**Non-admin writes.** The remaining unconditional back-end writes also moved
behind the same per-resource flags, without audit rows (they have no admin
actor): visit increments (`POST /api/visit/add` → `POST /internal/v1/visits/add`),
the reporter contracts (`grid-power`, ext-device `ping` — device upsert and
grid-state transition in Processing, broadcasts stay in the back-end), the
Telegram callback's chat-request insert (`POST /internal/v1/chats/incoming`;
the pong reply stays in the back-end), the message `last_sent_time` stamp
(`PATCH /internal/v1/messages/{id}/last-sent`, with a local-write fallback on
failure), the public push-device routes (register/current/subscriptions/
unregister — the endpoints app-back-end already used), and the FCM
invalid-token purge (`POST /internal/v1/push-devices/invalid-tokens`, local
fallback on failure). Push-topic seeding became the Beanie migration
`20261213170000_seed_default_push_topics` (insert-missing-by-key, so
production is untouched), and the default Deye connection seeding moved to
`StationConnectionSeederService` on module init (the back-end `_migrate`
writes stay for rollback, skipped while the flag is on). What still writes
MongoDB directly in the back-end after 6.2b: only the identity flows
(login/refresh/password — Phase 7) and the flag-off rollback paths.

### Identity user and login-history routing (Phase 7.4)

Processing reads `IDENTITY_API_URL` and the shared `INTERNAL_API_TOKEN`.
`FEATURE_USERS_VIA_IDENTITY` routes user list/detail/by-name and dropdown
lookups, user CRUD and reporter-token lifecycle, reporter grid-power and
device-ping name resolution, and user existence checks to Identity's private
`/internal/v1` API. When sorting ext-data by user, Processing obtains names
from Identity and does not `$lookup` the legacy `users` collection.
`FEATURE_LOGIN_HISTORY_VIA_IDENTITY` routes login-history reads to Identity;
the Python back-end uses the same flag for recording successful login events.
Both flags default off, preserving the legacy Mongo rollback path.

Identity calls fail closed: 400/404 and user-conflict 409 responses pass
through, service-auth/configuration and upstream 503 errors remain 503, and
timeouts, transport failures, and other upstream errors become 502. There is
no fallback to stale `svitlo_power.users` or `svitlo_power.login_history` data.
Identity-backed user responses include `hasApiKey`, but omit the stored
reporter token; explicit token creation still returns it once.

## Development

```bash
npm run build -w svitlo-power-processing
npm run lint -w svitlo-power-processing
npm run format:check -w svitlo-power-processing
npm test -w svitlo-power-processing
npm run start:dev -w svitlo-power-processing
```

## Tests

Tests use Node's built-in test runner (`node:test`) with `@nestjs/testing`,
matching `app-back-end`. No Jest.

```bash
npm test -w svitlo-power-processing
```
