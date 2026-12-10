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
  OutageScheduleFetchJob,
  type OutageScheduleFetchTickResult,
} from "../outages/outage-schedule-fetch.job.js";

export const OUTAGE_SCHEDULE_FETCH_JOB_NAME = "outage-schedule-fetch";

/** Legacy cadence: a 5-minute interval (`back-end/app/jobs/outages_schedule.py`). */
export const OUTAGE_SCHEDULE_FETCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Owns the recurring outage-schedule fetch schedule.
 *
 * The job body is thin: it delegates to {@link OutageScheduleFetchJob}, which
 * holds its own lease that makes the work single-writer across replicas.
 */
@Injectable()
export class OutageScheduleFetchScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(OutageScheduleFetchScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  /** Overlap guard, so a slow tick cannot overlap the next one. */
  private running = false;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly job: OutageScheduleFetchJob,
    private readonly metrics: MetricsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.capabilities.outageScheduleFetch) {
      this.logger.log(
        "Outage schedule fetch disabled: the back-end owns it (FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING is off)",
      );
      return;
    }
    // Run an immediate tick on bootstrap, matching the legacy Python job's
    // `next_run_time = datetime.now()` behavior.
    void this.runExclusive();
    this.timer = this.job.schedule(OUTAGE_SCHEDULE_FETCH_INTERVAL_MS, () =>
      this.runExclusive(),
    );
    this.logger.log(
      `Outage schedule fetch scheduled every ${OUTAGE_SCHEDULE_FETCH_INTERVAL_MS / 1000}s`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs one fetch tick unless a previous one is still in flight. */
  async runExclusive(): Promise<OutageScheduleFetchTickResult | null> {
    if (this.running) {
      this.logger.warn("Skipping outage schedule fetch tick: already running");
      return null;
    }
    this.running = true;
    const startedAt = Date.now();
    try {
      const result = await this.job.run();
      this.metrics.jobExecution(
        OUTAGE_SCHEDULE_FETCH_JOB_NAME,
        "ok",
        (Date.now() - startedAt) / 1000,
      );
      return result;
    } catch (error) {
      this.metrics.jobExecution(
        OUTAGE_SCHEDULE_FETCH_JOB_NAME,
        "error",
        (Date.now() - startedAt) / 1000,
      );
      this.metrics.outageScheduleFetchError("exception");
      this.logger.error(
        `Scheduled outage schedule fetch failed: ${(error as Error).message}`,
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
