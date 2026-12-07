import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { CronJob } from "cron";
import { processingConfig } from "../../config/processing.config.js";
import { MetricsService } from "../../metrics/metrics.service.js";
import { ExtDataRepository } from "../../database/repositories/ext-data.repository.js";
import { MessageDeliveriesRepository } from "../../database/repositories/message-deliveries.repository.js";
import { StationsDataRepository } from "../../database/repositories/stations-data.repository.js";
import { CLEANUP_LEASE } from "../../tokens.js";
import { ProcessingLease } from "../../lease/processing-lease.service.js";

/** Outcome of one cleanup tick, for logs and tests. */
export interface CleanupTickResult {
  /** Collections the tick evaluated. */
  considered: string[];
  /** Documents deleted per collection. */
  deleted: Record<string, number>;
  /** True when this replica skipped the tick. */
  skipped: boolean;
}

/**
 * The Processor's daily retention job.
 *
 * Ported from `back-end/app/jobs/maintenance.py` -> `MaintenanceService.delete_old_data`,
 * which deletes `StationData` and `ExtData` rows older than `STATISTIC_KEEP_DAYS`.
 * This issue also adds `message_deliveries` cleanup under the same setting.
 *
 * The legacy delete is a strict less-than: `last_update_time < now - keep_days`
 * and `received_at < now - keep_days`. A less-than-or-equal, or a day added
 * twice, is over-deletion, so the cutoff is pinned here and covered by a
 * boundary test.
 *
 * `@nestjs/schedule` is in-process, so every replica ticks; the
 * {@link ProcessingLease} makes the work single-writer.
 */
@Injectable()
export class CleanupJob {
  private readonly logger = new Logger(CleanupJob.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    @Inject(CLEANUP_LEASE) private readonly lease: ProcessingLease,
    private readonly stationsData: StationsDataRepository,
    private readonly extData: ExtDataRepository,
    private readonly messageDeliveries: MessageDeliveriesRepository,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Builds the recurring task that drives the daily cleanup cadence.
   *
   * The legacy job is a cron at 00:10 daily, so a `cron` expression matches it
   * exactly rather than a `setInterval` that would drift.
   */
  schedule(run: () => Promise<CleanupTickResult | null>): NodeJS.Timeout {
    // "0 10 0 * * *" = every day at 00:10:00, matching the legacy job.
    const job = new CronJob("0 10 0 * * *", async () => {
      void run();
    });
    job.start();
    return job as unknown as NodeJS.Timeout;
  }

  /** Runs one cleanup tick. */
  async run(): Promise<CleanupTickResult> {
    const result: CleanupTickResult = {
      considered: [],
      deleted: {},
      skipped: false,
    };

    if (!this.config.capabilities.cleanup) {
      // The back-end owns cleanup while the flag is off (the inverted gate is
      // fixed in the same release this job ships).
      result.skipped = true;
      return result;
    }

    if (!this.lease.isHolder && !(await this.lease.acquire())) {
      this.logger.warn("Skipping cleanup: lease not held");
      result.skipped = true;
      return result;
    }

    // The lease TTL is shorter than a slow tick, so it is renewed for as long
    // as this tick runs. `startScoped()` so the renewal is dropped when the
    // tick ends: an idle replica must not keep a lease alive.
    this.lease.startScoped();
    try {
      return await this.runCleanup();
    } finally {
      this.lease.stopRenewing();
    }
  }

  private async runCleanup(): Promise<CleanupTickResult> {
    const result: CleanupTickResult = {
      considered: [],
      deleted: {},
      skipped: false,
    };
    const startedAt = process.hrtime.bigint();
    const keepDays = this.config.statisticKeepDays;
    const timeout = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000);

    const collections: Array<{
      name: string;
      ids: () => Promise<string[]>;
      delete: () => Promise<number>;
    }> = [
      {
        name: "station_data",
        ids: async () => this.stationsData.findOlderThanIds(timeout),
        delete: async () => {
          await this.stationsData.deleteOldData(keepDays);
          return result.deleted["station_data"] ?? 0;
        },
      },
      {
        name: "ext_data",
        ids: async () => this.extData.findOlderThanIds(timeout),
        delete: async () => {
          await this.extData.deleteOldData(keepDays);
          return result.deleted["ext_data"] ?? 0;
        },
      },
      {
        name: "message_deliveries",
        ids: async () => this.messageDeliveries.findOlderThanIds(timeout),
        delete: async () => {
          await this.messageDeliveries.deleteOldData(keepDays);
          return result.deleted["message_deliveries"] ?? 0;
        },
      },
    ];

    for (const collection of collections) {
      result.considered.push(collection.name);
      const ids = await collection.ids();
      result.deleted[collection.name] = ids.length;
      const deleted = await collection.delete();
      result.deleted[collection.name] = deleted;
      this.metrics.cleanupDeleted(collection.name, deleted);
      this.logger.log(
        `Cleanup ${collection.name}: deleted=${deleted} older than ${timeout.toISOString()}`,
      );
    }

    this.metrics.cleanupDuration(
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );
    return result;
  }
}
