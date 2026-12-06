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
  PingCheckJob,
  type PingCheckTickResult,
} from "../ext-device/ping-check.job.js";

export const PING_CHECK_JOB_NAME = "ping-check";

/**
 * Cadence of the legacy job, in milliseconds.
 *
 * `back-end/app/jobs/ping_check.py` registers a 30-second interval, so the
 * Processor has to match it: a slower tick would let a user look offline for up
 * to a minute after their reporter came back.
 */
export const PING_CHECK_INTERVAL_MS = 30_000;

/**
 * Owns the recurring ext-device ping check schedule.
 *
 * The job body is thin: it delegates to {@link PingCheckJob}, which holds the
 * Redis lease that makes the work single-writer across replicas.
 */
@Injectable()
export class PingCheckScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(PingCheckScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  /** Overlap guard, so a slow tick cannot overlap the next one. */
  private running = false;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly job: PingCheckJob,
    private readonly metrics: MetricsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.capabilities.pingCheck) {
      this.logger.log(
        "Ping check disabled: the back-end owns it (FEATURE_PING_CHECK_PROCESSING is off)",
      );
      return;
    }
    this.timer = this.job.schedule(PING_CHECK_INTERVAL_MS, () =>
      this.runExclusive(),
    );
    this.logger.log(
      `Ping check scheduled every ${PING_CHECK_INTERVAL_MS / 1000}s`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs one tick unless a previous one is still in flight. */
  async runExclusive(): Promise<PingCheckTickResult | null> {
    if (this.running) {
      this.logger.warn("Skipping ping check tick: already running");
      return null;
    }
    this.running = true;
    const startedAt = Date.now();
    try {
      const result = await this.job.run();
      this.metrics.jobExecution(
        PING_CHECK_JOB_NAME,
        "ok",
        (Date.now() - startedAt) / 1000,
      );
      return result;
    } catch (error) {
      this.metrics.jobExecution(
        PING_CHECK_JOB_NAME,
        "error",
        (Date.now() - startedAt) / 1000,
      );
      this.metrics.pingCheckError("exception");
      this.logger.error(
        `Scheduled ping check failed: ${(error as Error).message}`,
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
