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
    const writer: GridStateWriter = {
      getLastGridState: async (userId) => {
        const last = await this.extData.getLastExtDataByUserId(userId);
        return last === null ? null : { gridState: last.gridState };
      },
      addGridState: async (userId, gridState, date) => {
        await this.extData.addExtData(userId, gridState, date);
      },
      broadcastGridStateChanged: () => this.broadcastGridStateChanged(),
    };

    const decisions = await checkPings(
      devices.map(toPingDevice),
      writer,
      now,
      (message) => this.logger.warn(message),
    );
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
