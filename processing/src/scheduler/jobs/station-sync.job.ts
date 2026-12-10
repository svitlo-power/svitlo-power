import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { CronJob } from "cron";
import { processingConfig } from "../../config/processing.config.js";
import { StationConnectionsRepository } from "../../database/repositories/station-connections.repository.js";
import { DEYE_POLLING_LEASE } from "../../tokens.js";
import { ProcessingLease } from "../../lease/processing-lease.service.js";
import { MetricsService } from "../../metrics/metrics.service.js";
import {
  StationSyncService,
  type StationSyncResult,
} from "../../stations/station-sync.service.js";
import { RefreshCoordinator } from "../../triggers/refresh-coordinator.service.js";

/** Outcome of one station-sync tick, for logs and tests. */
export interface StationSyncTickResult extends StationSyncResult {
  /** True when this replica skipped the tick. */
  skipped: boolean;
}

/** Refresh reason published after a station sync, as the legacy job did. */
const STATION_CHANGE_REASON = "station-change";

/**
 * The Processor's 3-hourly station sync.
 *
 * Ported from `back-end/app/jobs/stations.py` -> `sync_stations_scheduled`:
 * every connection **not** flagged `sync_stations_on_poll` is synced on the
 * every-3-hours cron cron. Connections flagged `sync_stations_on_poll` are synced
 * by the Deye polling tick instead (#219), so this job must not touch them.
 *
 * Fenced by the Deye polling lease (#226): station sync and polling are two
 * halves of the same Deye capability and must never run concurrently against
 * the same connection. The lease is renewed for the tick's duration and
 * dropped when it ends, so an idle replica does not keep it alive.
 */
@Injectable()
export class StationSyncJob {
  private readonly logger = new Logger(StationSyncJob.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    @Inject(DEYE_POLLING_LEASE) private readonly lease: ProcessingLease,
    private readonly connections: StationConnectionsRepository,
    private readonly sync: StationSyncService,
    private readonly refresh: RefreshCoordinator,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Builds the recurring task that drives the 3-hourly cadence.
   *
   * The legacy job is a cron at minute 0 of every third hour, so a `cron`
   * expression matches it exactly rather than a `setInterval` that would drift.
   */
  schedule(run: () => Promise<StationSyncTickResult | null>): CronJob {
    // "0 0 */3 * * *" = minute 0 of every third hour, matching the legacy job.
    const job = new CronJob("0 0 */3 * * *", async () => {
      void run();
    });
    job.start();
    return job;
  }

  /** Runs one station-sync tick. */
  async run(): Promise<StationSyncTickResult> {
    const result: StationSyncTickResult = {
      considered: 0,
      inserted: 0,
      updated: 0,
      failed: 0,
      secretKeyMismatches: 0,
      connectionFailures: 0,
      skipped: false,
    };

    if (!this.config.capabilities.deyePolling) {
      // The back-end owns station sync while the flag is off.
      result.skipped = true;
      return result;
    }

    if (!this.lease.isHolder && !(await this.lease.acquire())) {
      this.logger.warn("Skipping station sync: lease not held");
      result.skipped = true;
      return result;
    }

    this.lease.startScoped();
    try {
      return await this.runSync(result);
    } finally {
      this.lease.stopRenewing();
    }
  }

  private async runSync(
    result: StationSyncTickResult,
  ): Promise<StationSyncTickResult> {
    const connectionDocs = await this.connections.getConnections();
    const connectionIds = connectionDocs
      .filter((connection) => !connection.syncStationsOnPoll)
      .map((connection) => connection.id);

    if (connectionIds.length === 0) {
      this.logger.log(
        "Station sync: no connections due (all sync on poll or none configured)",
      );
      return result;
    }

    const syncResult = await this.sync.syncStations(connectionIds);
    Object.assign(result, syncResult);

    // A station change alters the dashboard snapshot, so it has to rebuild it
    // exactly as the legacy job's inline `refresh_and_publish()` did.
    await this.refreshDashboard();
    return result;
  }

  /**
   * Rebuilds the dashboard snapshot after a station sync.
   *
   * Fire-and-forget by design, mirroring the ping-check tick: a failed
   * rebuild is recorded but never fails the sync, and a standby's `no-lease`
   * result is not counted as an error.
   */
  private async refreshDashboard(): Promise<void> {
    this.metrics.refreshNotification(STATION_CHANGE_REASON);
    try {
      const result = await this.refresh.request(
        STATION_CHANGE_REASON,
        "processing-station-sync",
      );
      if (result.published) {
        this.metrics.setRefreshAcknowledgement(
          result.version,
          Date.now() / 1000,
        );
      } else if (result.reason === "no-lease") {
        // A standby replica is not an error.
      } else {
        this.metrics.refreshNotificationError(STATION_CHANGE_REASON);
      }
    } catch (error) {
      this.metrics.refreshNotificationError(STATION_CHANGE_REASON);
      this.logger.warn(
        `Station sync dashboard refresh failed: ${(error as Error).message}`,
      );
    }
  }
}
