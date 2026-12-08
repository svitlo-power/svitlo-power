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
import { CleanupJob } from "./jobs/cleanup.job.js";
import type { CleanupTickResult } from "./jobs/cleanup.job.js";

export const CLEANUP_JOB_NAME = "cleanup";

/**
 * Owns the recurring retention cleanup schedule.
 *
 * The job body is thin: it delegates to {@link CleanupJob}, which holds the
 * Redis lease that makes the work single-writer across replicas.
 */
@Injectable()
export class CleanupScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(CleanupScheduler.name);
  private timer: CronJob | null = null;
  /** Overlap guard, so a slow tick cannot overlap the next one. */
  private running = false;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly job: CleanupJob,
    private readonly metrics: MetricsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.capabilities.cleanup) {
      this.logger.log(
        "Cleanup disabled: the back-end owns it (FEATURE_CLEANUP_PROCESSING is off)",
      );
      return;
    }
    this.timer = this.job.schedule(() => this.runExclusive());
    this.logger.log("Cleanup scheduled daily at 00:10");
  }

  onModuleDestroy(): void {
    if (this.timer) this.timer.stop();
    this.timer = null;
  }

  /** Runs one cleanup tick unless a previous one is still in flight. */
  async runExclusive(): Promise<CleanupTickResult | null> {
    if (this.running) {
      this.logger.warn("Skipping cleanup tick: already running");
      return null;
    }
    this.running = true;
    const startedAt = Date.now();
    try {
      const result = await this.job.run();
      this.metrics.jobExecution(
        CLEANUP_JOB_NAME,
        "ok",
        (Date.now() - startedAt) / 1000,
      );
      return result;
    } catch (error) {
      this.metrics.jobExecution(
        CLEANUP_JOB_NAME,
        "error",
        (Date.now() - startedAt) / 1000,
      );
      this.metrics.cleanupError("exception");
      this.logger.error(
        `Scheduled cleanup failed: ${(error as Error).message}`,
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
