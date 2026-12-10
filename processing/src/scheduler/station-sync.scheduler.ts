import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { CronJob } from "cron";
import { processingConfig } from "../config/processing.config.js";
import { MetricsService } from "../metrics/metrics.service.js";
import {
  StationSyncJob,
  type StationSyncTickResult,
} from "./jobs/station-sync.job.js";

export const STATION_SYNC_JOB_NAME = "station-sync";

/**
 * Owns the recurring station-sync schedule.
 *
 * The job body is thin: it delegates to {@link StationSyncJob}, which holds
 * the Deye polling lease that makes the work single-writer across replicas.
 *
 * The cadence is the legacy every-3-hours cron cron from
 * `back-end/app/jobs/stations.py`.
 */
@Injectable()
export class StationSyncScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(StationSyncScheduler.name);
  private timer: CronJob | null = null;
  /** Overlap guard, so a slow tick cannot overlap the next one. */
  private running = false;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly job: StationSyncJob,
    private readonly metrics: MetricsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.capabilities.deyePolling) {
      this.logger.log(
        "Station sync disabled: the back-end owns it (FEATURE_DEYE_POLLING_PROCESSING is off)",
      );
      return;
    }
    this.timer = this.job.schedule(() => this.runExclusive());
    this.logger.log(
      "Station sync scheduled every 3 hours (cron 0 0 */3 * * *)",
    );
  }

  onModuleDestroy(): void {
    if (this.timer) this.timer.stop();
    this.timer = null;
  }

  /** Runs one station-sync tick unless a previous one is still in flight. */
  async runExclusive(): Promise<StationSyncTickResult | null> {
    if (this.running) {
      this.logger.warn("Skipping station sync tick: already running");
      return null;
    }
    this.running = true;
    const startedAt = Date.now();
    try {
      const result = await this.job.run();
      this.metrics.jobExecution(
        STATION_SYNC_JOB_NAME,
        "ok",
        (Date.now() - startedAt) / 1000,
      );
      return result;
    } catch (error) {
      this.metrics.jobExecution(
        STATION_SYNC_JOB_NAME,
        "error",
        (Date.now() - startedAt) / 1000,
      );
      this.metrics.stationSyncError("exception");
      this.logger.error(
        `Scheduled station sync failed: ${(error as Error).message}`,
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
