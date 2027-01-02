# Local metrics and logs

Start the application services first so the `svitlo-power_web_network` Docker
network and their metrics endpoints exist. Then start Prometheus, Loki, Alloy,
and Grafana:

```powershell
docker compose -f scraping\docker-compose.yml up -d
```

- Grafana: http://localhost:3000 (default login: `admin` / `admin`)
- Prometheus: http://localhost:9090
- Loki: http://localhost:3100 (API only; query it through Grafana Explore)
- Alloy: http://localhost:12345 (collector UI)

Prometheus scrapes `/metrics` from the backend services on the shared Docker
network every 15 seconds. The processing service uses port `9095`, the grid reporter
`9099`, and the three FastAPI services use their container HTTP port `5005`.
Redis is intentionally not included.

Container-level CPU and memory metrics are collected by cAdvisor, which reads
container stats from the Docker socket and exposes them on port `8080`. Prometheus
scrapes cAdvisor as the `cadvisor` job.

The "Svitlo Power - Service Overview" Grafana dashboard integrates container CPU
and memory metrics into the existing "Process CPU usage" and "Process resident
memory" panels alongside the process-level metrics, using the same scale.

A separate "Svitlo Power - Container Metrics" dashboard shows CPU and memory for
all containers discovered by cAdvisor.

The "Svitlo Power - Processing (Shadow)" dashboard covers the Phase 4
processing service: shadow parity against the legacy producer, comparison
outcomes, mismatch hotspots, snapshot age and version, build and publish
latency, scheduled job outcomes, lease churn, refresh coalescing, and write
errors. It also mirrors the process CPU, resident memory, and scrape-duration
panels so the service is observable without switching dashboards.

The scheduler runs in `svitlo-power-back-end` and publishes
`job_execution_success_total`, `job_execution_failure_total`, and
`job_execution_duration_seconds`. Success and duration series are initialized
for registered jobs at scheduler startup. Failure series start at zero and
increase when a job fails or is missed. Ownership-change and next-run metrics
are not published.

Stop only the monitoring services with:

```powershell
docker compose -f scraping\docker-compose.yml down
```

Prometheus history, Loki logs, and Grafana settings persist in named Docker
volumes. Add `-v` to `down` only if you also want to remove those stored data
volumes.

## Logs (Loki + Alloy)

Grafana Alloy discovers the `processing`, `app-back-end`, `identity` and
`grid-reporter` containers via the Docker socket, parses their pino JSON
stdout, and pushes it to Loki. The `service` and `level` fields become Loki
labels; `/health/ready` healthcheck noise is dropped in the Alloy pipeline.
Query logs in Grafana Explore with the Loki datasource, for example:

```logql
{service="processing"}
{service="app-back-end", level="warn"}
{service="grid-reporter", level=~"warn|error"}
{service="processing"} | json | reqId="..."
```

Retention is 30 days for both Prometheus (`--storage.tsdb.retention.time=30d`)
and Loki (`retention_period: 720h` in `loki/loki-config.yaml`, enforced by the
compactor). Local container logs are bounded separately by Docker's json-file
rotation (`max-size: 10m`, `max-file: 30`) on the pino services in the main
`docker-compose.yml`; Loki is the durable copy.

Provisioned alerts in `grafana/provisioning/alerting/loki-logs.yml` fire on
error logs (any in 5m) and warning bursts (>20 in 5m) for the processing,
app-back-end and grid-reporter services. The Service Overview dashboard shows
matching error/warning count badges at the top.
