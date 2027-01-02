# svitlo-power-grid-reporter

NestJS port of the legacy Python `grid-reporter` service (now kept in
`grid-reporter-legacy/` for rollback). It stays a separate, independently
deployable service: one polling worker per client in `clients.json` polls the
Deye API for one station, derives `grid_state = abs(grid_power) > 0.1`, and
posts grid on/off transitions to `POST {ext_data_url}`.

## Behaviour (parity with the Python service)

- **Clients**: loaded from `CLIENTS_PATH` (a file or a directory of `*.json`
  files); accepts `{"clients": [...]}`, a bare array, or a single object.
  Invalid entries are logged and skipped. The path is re-read every
  `CLIENTS_RELOAD_INTERVAL` seconds (default 120) so clients can be added,
  removed or changed without a restart.
- **Empty/missing file**: the service keeps running with zero polling jobs
  (health/readiness stay healthy) instead of exiting into a restart loop.
- **Deye**: uses `BaseDeyeClient` from `@svitlo-power/shared-typescript`
  (`getStationData`), with `HTTP_TIMEOUT` applied as the per-request timeout.
- **Change detection**: the last successfully reported state lives in
  `STATE_PATH` (`state.json` file map or directory of `<client_id>.json`);
  the first observation always posts and state is saved only after a
  successful POST. A failed Deye call, missing `grid_state` or failed POST is
  logged and skipped, never fatal.
- **Transformers**: alias precedence `gridPower`/`grid_power`/`purchasePower`/
  `purchase_power`/`wirePower`/`wire_power`, values rounded to 3 decimals,
  threshold `abs(grid_power) > 0.1`.
- **Cadence**: per-client `poll_interval` > global `POLL_INTERVAL` > 240 s,
  immediate first tick, no overlapping ticks per client.
- **Reporting**: `POST {ext_data_url}` with `{"grid_power": {"state": bool}}`;
  per-client `ext_data_token` overrides `EXT_DATA_TOKEN`; a token already
  starting with `Bearer ` is sent as-is.

## HTTP surface

`HEALTH_PORT` (default 8081, compose `9099`) serves:

- `GET /health/live` → `{"status": "alive"}`
- `GET /health/ready` → `deye_clients` + `state_store` checks; returns `503`
  when not ready (Processing convention)
- `GET /health` → full report
- `GET /metrics` → Prometheus metrics (same port, as in the Python service)

## Configuration

| Variable                   | Default       | Purpose                                                              |
| -------------------------- | ------------- | -------------------------------------------------------------------- |
| `POLL_INTERVAL`            | `240`         | Global polling cadence (seconds) fallback                            |
| `DEYE_BASE_URL`            | _(unset)_     | Fallback Deye base URL for clients without `deye.base_url`           |
| `EXT_DATA_URL`             | _(unset)_     | Global reporting URL fallback                                        |
| `EXT_DATA_TOKEN`           | _(unset)_     | Global bearer token fallback                                         |
| `HTTP_TIMEOUT`             | `20`          | Timeout (seconds) for Deye and ext-data requests                     |
| `HEALTH_PORT`              | `8081`        | Port for health endpoints and `/metrics`                             |
| `CLIENTS_PATH`             | `clients.json`| Clients file or directory                                            |
| `STATE_PATH`               | `state.json`  | State file or directory                                              |
| `CLIENTS_RELOAD_INTERVAL`  | `120`         | Seconds between clients.json reloads                                 |
| `GRID_REPORTER_LOG_LEVEL`  | `info`        | Pino log level (`LOG_LEVEL` accepted as legacy fallback)             |
| `GRID_REPORTER_LOG_PRETTY` | `false`       | Pretty logs outside production                                       |

In production the log level is floored at `warn` (relaxed to `info` when
`DEBUG=true`), matching `resolveLogLevel` in the other NestJS services.

Metrics series names are kept from the Python service:
`job_execution_duration_seconds{job_id,service}`,
`job_execution_success_total{job_id,service}`,
`job_execution_failure_total{job_id,service,error_type}` and
`service_version_info{service="grid-reporter",version}`, with
`job_id=client_poll_<client_id>`.

## Development

```bash
npm run build -w svitlo-power-grid-reporter
npm run lint -w svitlo-power-grid-reporter
npm run format:check -w svitlo-power-grid-reporter
npm test -w svitlo-power-grid-reporter
```

Tests use Node's built-in test runner (`node:test`) — no Jest.

## Rollback

`clients.json` and `state.json` formats are unchanged. To roll back, stop the
NestJS container and start the legacy Python image with the same mounts via
`docker-compose.grid-reporter-legacy.yml`.
