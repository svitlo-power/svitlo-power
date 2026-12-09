import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../config/processing.config.js";
import { MetricsService } from "../metrics/metrics.service.js";
import {
  DeyePollingJob,
  type DeyePollingTickResult,
} from "./jobs/deye-polling.job.js";

export const DEYE_POLLING_JOB_NAME = "deye-polling";

/**
 * Owns the recurring Deye polling schedule.
 *
 * The job body is thin: it delegates to {@link DeyePollingJob}, which holds
 * the Redis lease that makes the work single-writer across replicas.
 *
 * The cadence comes from `DEYE_FETCH_INTERVAL` (default 120s), matching the
 * legacy `back-end/app/jobs/stations.py` interval job.
 */
@Injectable()
export class DeyePollingScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DeyePollingScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  /** Overlap guard, so a slow tick cannot overlap the next one. */
  private running = false;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly job: DeyePollingJob,
    private readonly metrics: MetricsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.capabilities.deyePolling) {
      this.logger.log(
        "Deye polling disabled: the back-end owns it (FEATURE_DEYE_POLLING_PROCESSING is off)",
      );
      return;
    }
    // Run an immediate tick on bootstrap, matching the legacy Python job's
    // `next_run_time = datetime.now()` behavior. This avoids a measurement
    // gap of up to one fetch interval during cutover.
    await this.runExclusive();
    this.timer = this.job.schedule(this.config.deyeFetchIntervalMs, () =>
      this.runExclusive(),
    );
    this.logger.log(
      `Deye polling scheduled every ${this.config.deyeFetchIntervalMs / 1000}s`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs one Deye polling tick unless a previous one is still in flight. */
  async runExclusive(): Promise<DeyePollingTickResult | null> {
    if (this.running) {
      this.logger.warn("Skipping Deye polling tick: already running");
      return null;
    }
    this.running = true;
    const startedAt = Date.now();
    try {
      const result = await this.job.run();
      this.metrics.jobExecution(
        DEYE_POLLING_JOB_NAME,
        "ok",
        (Date.now() - startedAt) / 1000,
      );
      return result;
    } catch (error) {
      this.metrics.jobExecution(
        DEYE_POLLING_JOB_NAME,
        "error",
        (Date.now() - startedAt) / 1000,
      );
      this.metrics.deyePollingError("exception");
      this.logger.error(
        `Scheduled Deye polling failed: ${(error as Error).message}`,
      );
      return null;
    } finally {
      this.running = false;
    }
  }

  /** Overlap guard state, exposed for diagnostics and tests. */
  get isRunning(): boolean {
    return this.running;
  }
}
