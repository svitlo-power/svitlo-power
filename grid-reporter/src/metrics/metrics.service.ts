import { Inject, Injectable } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "@prometheus-io/client";
import { gridReporterConfig } from "../config/grid-reporter.config.js";

export const SERVICE_NAME = "grid-reporter";

/**
 * Prometheus metrics for grid-reporter.
 *
 * Series names are kept identical to the Python service
 * (`job_execution_*` with `service="grid-reporter"`) so existing dashboards
 * and alerts survive the cutover; do not rename them to processing's
 * `processing_job_*` convention.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  private readonly jobDuration = new Histogram({
    name: "job_execution_duration_seconds",
    help: "Job execution duration in seconds",
    labelNames: ["job_id", "service"],
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
    registers: [this.registry],
  });
  private readonly jobSuccess = new Counter({
    name: "job_execution_success_total",
    help: "Total number of successful job executions",
    labelNames: ["job_id", "service"],
    registers: [this.registry],
  });
  private readonly jobFailure = new Counter({
    name: "job_execution_failure_total",
    help: "Total number of failed job executions",
    labelNames: ["job_id", "service", "error_type"],
    registers: [this.registry],
  });

  constructor(
    @Inject(gridReporterConfig.KEY)
    config: ConfigType<typeof gridReporterConfig>,
  ) {
    collectDefaultMetrics({ register: this.registry });
    new Gauge({
      name: "service_version_info",
      help: "Service version information",
      labelNames: ["service", "version"],
      registers: [this.registry],
    })
      .labels({ service: SERVICE_NAME, version: config.version })
      .set(1);
  }

  /** Pre-creates the zero-valued series for a scheduled job. */
  ensureJob(jobId: string): void {
    const labels = { job_id: jobId, service: SERVICE_NAME };
    this.jobSuccess.labels(labels).inc(0);
    this.jobFailure.labels({ ...labels, error_type: "none" }).inc(0);
    this.jobDuration.labels(labels);
  }

  observeJobDuration(jobId: string, seconds: number): void {
    this.jobDuration
      .labels({ job_id: jobId, service: SERVICE_NAME })
      .observe(seconds);
  }

  recordJobSuccess(jobId: string): void {
    this.jobSuccess.labels({ job_id: jobId, service: SERVICE_NAME }).inc();
  }

  recordJobFailure(jobId: string, errorType: string): void {
    this.jobFailure
      .labels({ job_id: jobId, service: SERVICE_NAME, error_type: errorType })
      .inc();
  }
}
