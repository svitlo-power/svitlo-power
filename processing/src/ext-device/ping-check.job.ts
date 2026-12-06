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
import {
  ACTIVE_WINDOW_SECONDS,
  checkPings,
  normaliseUpdatedAt,
  type GridStateDecision,
  type GridStateWriter,
  type PingDevice,
} from "./grid-state.js";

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
    // as this tick runs; `release()` stays the scheduler's call.
    this.lease.start();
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

    this.metrics.observePingCheckDuration(
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );

    result.considered = decisions.length;
    result.changed = decisions.filter((decision) => decision.changed).length;
    result.orphaned = devices.filter((device) => device.userId === null).length;
    result.decisions = decisions;
    this.logger.log(
      `Ping check tick: considered=${result.considered} changed=${result.changed} orphaned=${result.orphaned} window=${ACTIVE_WINDOW_SECONDS}s`,
    );
    return result;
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
    // through, which fails the tick exactly where the Python subtraction does.
    updatedAt:
      device.updatedAt === null ? null : normaliseUpdatedAt(device.updatedAt),
    userId: device.userId,
  };
}
