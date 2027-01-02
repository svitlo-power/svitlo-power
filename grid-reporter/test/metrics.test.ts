import assert from "node:assert/strict";
import { test } from "node:test";
import { MetricsController } from "../src/metrics/metrics.controller.js";
import { MetricsService } from "../src/metrics/metrics.service.js";

test("metrics keep the Python series names and labels", async () => {
  const metrics = new MetricsService({
    version: "1.2.3",
  } as any);
  const jobId = "client_poll_c1";
  metrics.ensureJob(jobId);
  metrics.recordJobSuccess(jobId);
  metrics.recordJobFailure(jobId, "Error");
  metrics.observeJobDuration(jobId, 0.25);

  const body = await metrics.registry.metrics();
  assert.match(
    body,
    /service_version_info\{service="grid-reporter",version="1\.2\.3"\} 1/,
  );
  assert.match(
    body,
    /job_execution_success_total\{job_id="client_poll_c1",service="grid-reporter"\} 1/,
  );
  assert.match(
    body,
    /job_execution_failure_total\{job_id="client_poll_c1",service="grid-reporter",error_type="Error"\} 1/,
  );
  assert.match(
    body,
    /job_execution_duration_seconds_count\{job_id="client_poll_c1",service="grid-reporter"\} 1/,
  );
});

test("metrics endpoint writes the Prometheus payload with its content type", async () => {
  const metrics = new MetricsService({ version: "1.2.3" } as any);
  const controller = new MetricsController(metrics);
  const headers: Record<string, string> = {};
  let sent = "";
  const response = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
      return undefined;
    },
    send: (body: string) => {
      sent = body;
      return undefined;
    },
  } as any;

  await controller.getMetrics(response);
  assert.match(headers["Content-Type"], /text\/plain/);
  assert.match(sent, /service_version_info/);
});
