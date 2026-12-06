import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { RedisClientType } from "redis";
import { processingConfig } from "../config/processing.config.js";
import { ExtDataRepository } from "../database/repositories/ext-data.repository.js";
import {
  ExtDeviceRecord,
  ExtDevicesRepository,
} from "../database/repositories/ext-devices.repository.js";
import { PING_CHECK_LEASE, REDIS_WRITER } from "../tokens.js";
import { ProcessingLease } from "../lease/processing-lease.service.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { RedisEventsClient } from "../shared.js";
import { PingCheckShadowComparator } from "../shadow/ping-check-shadow-comparator.service.js";
import { RefreshCoordinator } from "../triggers/refresh-coordinator.service.js";
import {
  ACTIVE_WINDOW_SECONDS,
  checkPings,
  normaliseUpdatedAt,
  type GridStateDecision,
  type GridStateWriter,
  type PingDevice,
} from "./grid-state.js";

/** Refresh reason published when a grid-state change alters the snapshot. */
const STATION_CHANGE_REASON = "station-change";

/** Outcome of one ping-check tick, for logs and tests. */
export interface PingCheckTickResult {
  /** Users the tick evaluated. */
  considered: number;
  /** Users whose grid state actually changed. */
  changed: number;
  /** Devices dropped for having no owner. */
  orphaned: number;
  /** True when this replica skipped the tick. */
  skipped: boolean;
  /** True while the tick derived and compared without writing (shadow mode). */
  shadow: boolean;
  /** Per-user decisions, exposed for the shadow comparison. */
  decisions: GridStateDecision[];
}

/**
 * The Processor's ext-device ping check.
 *
 * Ported from `ExtDeviceService.check_pings`: devices are grouped by owner, a
 * user counts as grid-on when any of their devices reported inside the last 120
 * seconds, and a new `ExtData` row plus an `ext_data_updated` broadcast happen
 * only when the state actually changes.
 *
 * The device-facing `POST /api/ext-device/ping` route stays on the back-end;
 * only this scheduled check moves (#221).
 *
 * Two flags decide who writes, and they are independent:
 *
 * | `FEATURE_PING_CHECK_PROCESSING` | `FEATURE_PROCESSING_SHADOW_MODE` | Behaviour |
 * | --- | --- | --- |
 * | off | off | the back-end owns the check; this tick is inert |
 * | on | off | the Processor writes; the legacy job is gated off |
 * | on | on | **shadow**: the Processor derives and compares, writes nothing |
 *
 * The shadow row is the 7-day acceptance gate: a single divergent user blocks
 * the cutover, so the comparison is read-only and can never influence the state
 * it measures.
 *
 * `@nestjs/schedule` is in-process, so every replica ticks; the
 * {@link ProcessingLease} makes the work single-writer.
 */
@Injectable()
export class PingCheckJob {
  private readonly logger = new Logger(PingCheckJob.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    @Inject(PING_CHECK_LEASE)
    private readonly lease: ProcessingLease,
    @Inject(REDIS_WRITER) private readonly redis: RedisClientType,
    private readonly devices: ExtDevicesRepository,
    private readonly extData: ExtDataRepository,
    private readonly shadow: PingCheckShadowComparator,
    private readonly refresh: RefreshCoordinator,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Builds the recurring task that drives the ping-check interval.
   *
   * A `setInterval` rather than a cron expression: the legacy cadence is 30
   * **seconds**, which a 5-field cron cannot express.
   */
  schedule(
    intervalMs: number,
    run: () => Promise<PingCheckTickResult | null>,
  ): NodeJS.Timeout {
    const timer = setInterval(() => {
      void run();
    }, intervalMs);
    timer.unref?.();
    return timer;
  }

  /** Runs one ping-check tick. */
  async run(now: Date = new Date()): Promise<PingCheckTickResult> {
    const result: PingCheckTickResult = {
      considered: 0,
      changed: 0,
      orphaned: 0,
      skipped: false,
      shadow: false,
      decisions: [],
    };

    if (!this.config.capabilities.pingCheck) {
      // The back-end owns the check while the flag is off.
      result.skipped = true;
      return result;
    }

    if (!this.lease.isHolder && !(await this.lease.acquire())) {
      this.logger.warn("Skipping ping check: lease not held");
      result.skipped = true;
      return result;
    }

    // The lease TTL is shorter than a slow tick, so it is renewed for as long
    // as this tick runs. `startScoped()` (not `start()`) so the renewal is
    // dropped when the tick ends: an idle replica must not keep a lease alive.
    // `release()` stays the scheduler's call.
    this.lease.startScoped();
    try {
      return await this.runCheck(now, result);
    } finally {
      this.lease.stopRenewing();
    }
  }

  private async runCheck(
    now: Date,
    result: PingCheckTickResult,
  ): Promise<PingCheckTickResult> {
    const startedAt = process.hrtime.bigint();
    const devices = await this.devices.getAllDevices();
    const writer = this.writer();

    const decisions = await checkPings(
      devices.map(toPingDevice),
      writer,
      now,
      (message) => this.logger.warn(message),
    );

    result.shadow = this.config.shadowModeEnabled;
    if (result.shadow) {
      const comparison = await this.shadow.compare(decisions);
      this.logger.log(
        `Shadow ping check: derived=${decisions.length} matched=${comparison.matches} mismatches=${comparison.mismatches} reason=${comparison.reason ?? "compared"}`,
      );
    }

    // A grid-state change alters `isGridAvailable` in the dashboard snapshot,
    // so it has to rebuild it exactly as the legacy job's inline
    // `refresh_and_publish()` did. Skipped in shadow mode: the back-end stays
    // the only writer, so the shadow tick must not trigger a build.
    const changedUsers = decisions.filter((decision) => decision.changed);
    if (changedUsers.length > 0 && !result.shadow) {
      await this.refreshDashboard(changedUsers.length);
    }

    this.metrics.observePingCheckDuration(
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );

    result.considered = decisions.length;
    result.changed = decisions.filter((decision) => decision.changed).length;
    // Devices the tick could not evaluate: no owner, or no usable `updated_at`.
    // Both are dropped with a warning inside `checkPings`.
    result.orphaned = devices.filter(
      (device) =>
        device.userId === null ||
        !(device.updatedAt instanceof Date) ||
        Number.isNaN(device.updatedAt.getTime()),
    ).length;
    result.decisions = decisions;
    this.logger.log(
      `Ping check tick: considered=${result.considered} changed=${result.changed} orphaned=${result.orphaned} window=${ACTIVE_WINDOW_SECONDS}s`,
    );
    return result;
  }

  /**
   * Rebuilds the dashboard snapshot after a grid-state change.
   *
   * Fire-and-forget by design: the legacy `notify_data_changed` swallowed its
   * own errors so a domain write never failed because Processing was
   * unreachable, and a failed rebuild must not fail the ping tick either. The
   * outcome is still recorded — `no-lease` (a standby) is not an error, while
   * any other unpublished result is.
   */
  private async refreshDashboard(changedUsers: number): Promise<void> {
    this.metrics.refreshNotification(STATION_CHANGE_REASON);
    try {
      const result = await this.refresh.request(
        STATION_CHANGE_REASON,
        "processing-ping-check",
      );
      if (result.published) {
        this.metrics.setRefreshAcknowledgement(
          result.version,
          Date.now() / 1000,
        );
      } else if (result.reason === "no-lease") {
        // A standby replica is not an error: with N replicas every tick would
        // otherwise add N-1 "errors" indistinguishable from real failures.
      } else {
        this.metrics.refreshNotificationError(STATION_CHANGE_REASON);
      }
      this.logger.log(
        `Ping check refreshed dashboard for ${changedUsers} user(s): published=${result.published} version=${result.version} reason=${result.reason ?? "ok"}`,
      );
    } catch (error) {
      this.metrics.refreshNotificationError(STATION_CHANGE_REASON);
      this.logger.warn(
        `Ping check dashboard refresh failed: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Builds the writer the tick's decisions are applied through.
   *
   * In shadow mode the write and the broadcast are both no-ops: the legacy
   * back-end stays the only writer, so the comparison measures the port rather
   * than the state the port itself produced.
   */
  private writer(): GridStateWriter {
    const readLast = async (userId: string) => {
      const last = await this.extData.getLastExtDataByUserId(userId);
      return last === null ? null : { gridState: last.gridState };
    };
    if (this.config.shadowModeEnabled) {
      return {
        getLastGridState: readLast,
        addGridState: async () => undefined,
        broadcastGridStateChanged: async () => undefined,
      };
    }
    return {
      getLastGridState: readLast,
      addGridState: async (userId, gridState, date) => {
        await this.extData.addExtData(userId, gridState, date);
      },
      broadcastGridStateChanged: () => this.broadcastGridStateChanged(),
    };
  }

  /**
   * Publishes `ext_data_updated` on the public SSE channel.
   *
   * The payload is exactly what `EventsService.broadcast_public` writes, so the
   * SSE back-end and every client see the same event as before.
   */
  private async broadcastGridStateChanged(): Promise<void> {
    await this.redis.publish(
      RedisEventsClient.publicChannel,
      JSON.stringify({ type: "ext_data_updated", data: null, private: false }),
    );
    this.metrics.pingCheckBroadcast();
  }
}

function toPingDevice(device: ExtDeviceRecord): PingDevice {
  return {
    macAddress: device.macAddress,
    // A BSON date is UTC already; the call keeps the port aligned with the
    // legacy in-place normalisation of a naive `updated_at`. `null` is passed
    // through: `groupDevicesByUser` drops the device with a warning instead of
    // failing the whole tick, as the Python subtraction would.
    updatedAt:
      device.updatedAt === null ? null : normaliseUpdatedAt(device.updatedAt),
    userId: device.userId,
  };
}
