import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { RedisClientType } from "redis";
import {
  YasnoClient,
  YasnoValidationError,
  type YasnoRegion,
} from "@svitlo-power/shared-typescript";
import { processingConfig } from "../config/processing.config.js";
import { OutagesScheduleRepository } from "../database/repositories/outages-schedule.repository.js";
import { SettingsRepository } from "../database/repositories/settings.repository.js";
import { OUTAGE_SCHEDULE_LEASE, REDIS_WRITER } from "../tokens.js";
import { ProcessingLease } from "../lease/processing-lease.service.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { RedisEventsClient } from "../shared.js";
import { RefreshCoordinator } from "../triggers/refresh-coordinator.service.js";

/** Setting keys the fetch resolves, mirroring `config_settings.py`. */
export const OUTAGES_SCHEDULE_ENABLED_SETTING_KEY =
  "dashboard_outages_schedule_enabled";
export const OUTAGES_SCHEDULE_REGION_SETTING_KEY =
  "dashboard_outages_schedule_region";
export const OUTAGES_SCHEDULE_DSO_SETTING_KEY =
  "dashboard_outages_schedule_dso";

/** Legacy Yasno ids, used when the configured value is a name. */
export const LEGACY_YASNO_REGION_NAME = "Kyiv";
export const LEGACY_YASNO_REGION_ID = 25;
export const LEGACY_YASNO_PROVIDER_NAME = "Yasno";
export const LEGACY_YASNO_PROVIDER_ID = 902;

/** Refresh reason published after a schedule update, as the legacy job did. */
const OUTAGES_CHANGE_REASON = "outages-change";

/** Outcome of one outage-schedule fetch tick, for logs and tests. */
export interface OutageScheduleFetchTickResult {
  /** True when this replica skipped the tick (flag off or lease not held). */
  skipped: boolean;
  /** Why the tick ended without writing, when it did. */
  reason:
    | "flag-off"
    | "no-lease"
    | "unconfigured"
    | "disabled"
    | "region-unavailable"
    | "provider-unavailable"
    | "discovery-failed"
    | "fetch-failed"
    | "updated"
    | null;
  /** Resolved region id, when resolution reached it. */
  regionId: number | null;
  /** Resolved provider id, when resolution reached it. */
  providerId: number | null;
  /** Queues written to the Redis hash. */
  queuesWritten: number;
}

/**
 * The Processor's Yasno outage-schedule fetch.
 *
 * Ported from `back-end/app/jobs/outages_schedule.py` ->
 * `update_outages_schedule` plus `OutagesScheduleService.update`. The
 * region/DSO resolution is ported whole, not just the fetch: it reads the
 * three `dashboard_outages_schedule_*` settings, falls back to the legacy
 * Kyiv/Yasno ids when the configured value is a name, rewrites a name-valued
 * setting to the numeric id (persisting `setting_type = "number"`), and
 * returns early when the schedule is disabled. Dropping any of that changes
 * which queue is written.
 *
 * Fenced by its own lease (#226): a slow Yasno response must not stall
 * snapshot builds, delivery, the ping check, cleanup, or Deye polling.
 */
@Injectable()
export class OutageScheduleFetchJob {
  private readonly logger = new Logger(OutageScheduleFetchJob.name);
  private readonly yasno: YasnoClient;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    @Inject(OUTAGE_SCHEDULE_LEASE) private readonly lease: ProcessingLease,
    @Inject(REDIS_WRITER) private readonly redis: RedisClientType,
    private readonly settings: SettingsRepository,
    private readonly schedules: OutagesScheduleRepository,
    private readonly refresh: RefreshCoordinator,
    private readonly metrics: MetricsService,
  ) {
    this.yasno = new YasnoClient();
  }

  /**
   * Builds the recurring task that drives the 5-minute cadence.
   *
   * A `setInterval` rather than a cron expression: the legacy cadence is a
   * 5-minute interval, matching `back-end/app/jobs/outages_schedule.py`.
   */
  schedule(
    intervalMs: number,
    run: () => Promise<OutageScheduleFetchTickResult | null>,
  ): NodeJS.Timeout {
    const timer = setInterval(() => {
      void run();
    }, intervalMs);
    timer.unref?.();
    return timer;
  }

  /** Runs one outage-schedule fetch tick. */
  async run(): Promise<OutageScheduleFetchTickResult> {
    const result: OutageScheduleFetchTickResult = {
      skipped: false,
      reason: null,
      regionId: null,
      providerId: null,
      queuesWritten: 0,
    };

    if (!this.config.capabilities.outageScheduleFetch) {
      // The back-end owns the fetch while the flag is off.
      result.skipped = true;
      result.reason = "flag-off";
      return result;
    }

    if (!this.lease.isHolder && !(await this.lease.acquire())) {
      this.logger.warn("Skipping outage schedule fetch: lease not held");
      result.skipped = true;
      result.reason = "no-lease";
      return result;
    }

    this.lease.startScoped();
    try {
      return await this.runFetch(result);
    } finally {
      this.lease.stopRenewing();
    }
  }

  private async runFetch(
    result: OutageScheduleFetchTickResult,
  ): Promise<OutageScheduleFetchTickResult> {
    const startedAt = process.hrtime.bigint();
    try {
      const enabled = await this.settings.getBoolean(
        OUTAGES_SCHEDULE_ENABLED_SETTING_KEY,
        false,
      );
      const regionSetting = await this.settings.getValue<unknown>(
        OUTAGES_SCHEDULE_REGION_SETTING_KEY,
        null,
      );
      const dsoSetting = await this.settings.getValue<unknown>(
        OUTAGES_SCHEDULE_DSO_SETTING_KEY,
        null,
      );

      if (!regionSetting || !dsoSetting) {
        if (enabled) {
          this.logger.warn(
            "Outage schedule is enabled without a configured region and provider",
          );
        }
        result.reason = "unconfigured";
        this.metrics.outageScheduleFetchRun("unconfigured");
        return result;
      }
      if (
        !enabled &&
        asId(regionSetting) !== null &&
        asId(dsoSetting) !== null
      ) {
        result.reason = "disabled";
        this.metrics.outageScheduleFetchRun("disabled");
        return result;
      }

      let regions: YasnoRegion[];
      try {
        regions = await this.yasno.fetchRegions();
      } catch (error) {
        this.logger.warn(
          `Unable to discover outage schedule region/provider: ${(error as Error).message}`,
        );
        result.reason = "discovery-failed";
        this.metrics.outageScheduleFetchRun("unavailable");
        this.metrics.outageScheduleFetchError("discovery-failed");
        return result;
      }

      const regionId = asId(regionSetting);
      let region =
        regionId !== null
          ? regions.find((item) => item.id === regionId)
          : regions.find((item) => item.value === regionSetting);
      if (region === undefined && regionSetting === LEGACY_YASNO_REGION_NAME) {
        region = regions.find((item) => item.id === LEGACY_YASNO_REGION_ID);
      }
      if (region === undefined) {
        this.logger.warn(
          `Configured outage region ${String(regionSetting)} is no longer available`,
        );
        result.reason = "region-unavailable";
        this.metrics.outageScheduleFetchRun("unavailable");
        return result;
      }
      result.regionId = region.id;

      const providerId = asId(dsoSetting);
      let provider =
        providerId !== null
          ? region.dsos.find((item) => item.id === providerId)
          : region.dsos.find((item) => item.name === dsoSetting);
      if (
        provider === undefined &&
        dsoSetting === LEGACY_YASNO_PROVIDER_NAME &&
        region.id === LEGACY_YASNO_REGION_ID
      ) {
        provider = region.dsos.find(
          (item) => item.id === LEGACY_YASNO_PROVIDER_ID,
        );
      }
      if (provider === undefined) {
        this.logger.warn(
          `Configured outage provider ${String(dsoSetting)} is unavailable in ${region.value}`,
        );
        result.reason = "provider-unavailable";
        this.metrics.outageScheduleFetchRun("unavailable");
        return result;
      }
      result.providerId = provider.id;

      if (typeof regionSetting !== "number") {
        const saved = await this.settings.setValue(
          OUTAGES_SCHEDULE_REGION_SETTING_KEY,
          region.id,
        );
        if (saved !== null) {
          await this.settings.saveSetting(OUTAGES_SCHEDULE_REGION_SETTING_KEY, {
            setting_type: "number",
          });
        }
      }
      if (typeof dsoSetting !== "number") {
        const saved = await this.settings.setValue(
          OUTAGES_SCHEDULE_DSO_SETTING_KEY,
          provider.id,
        );
        if (saved !== null) {
          await this.settings.saveSetting(OUTAGES_SCHEDULE_DSO_SETTING_KEY, {
            setting_type: "number",
          });
        }
      }

      if (!enabled) {
        result.reason = "disabled";
        this.metrics.outageScheduleFetchRun("disabled");
        return result;
      }

      let schedule;
      try {
        schedule = await this.yasno.fetchSchedule(region.id, provider.id);
      } catch (error) {
        this.logger.error(
          `YASNO outage schedule fetch failed: ${(error as Error).message}`,
        );
        result.reason = "fetch-failed";
        this.metrics.outageScheduleFetchRun("failed");
        this.metrics.outageScheduleFetchError(
          error instanceof YasnoValidationError ? "validation" : "fetch-failed",
        );
        return result;
      }

      await this.schedules.setSchedule(schedule);
      result.queuesWritten = Object.keys(schedule).length;
      await this.broadcastOutagesUpdated();

      result.reason = "updated";
      this.metrics.outageScheduleFetchRun("updated");
      this.logger.log(
        `Outage schedule updated: region=${region.id} provider=${provider.id} queues=${result.queuesWritten}`,
      );

      // The job is registered for a single configured region/provider, so
      // this refresh runs once per invocation, after the update, exactly as
      // the legacy job's inline `refresh_and_publish()` did.
      await this.refreshDashboard();
      return result;
    } finally {
      this.metrics.observeOutageScheduleFetchDuration(
        Number(process.hrtime.bigint() - startedAt) / 1e9,
      );
    }
  }

  /**
   * Publishes `outages_updated` on the public SSE channel.
   *
   * The payload is exactly what `EventsService.broadcast_public` writes, so
   * the SSE back-end and every client see the same event as before.
   */
  private async broadcastOutagesUpdated(): Promise<void> {
    await this.redis.publish(
      RedisEventsClient.publicChannel,
      JSON.stringify({ type: "outages_updated", data: null, private: false }),
    );
  }

  /**
   * Rebuilds the dashboard snapshot after a schedule update.
   *
   * Fire-and-forget by design, mirroring the ping-check tick: a failed
   * rebuild is recorded but never fails the fetch, and a standby's
   * `no-lease` result is not counted as an error.
   */
  private async refreshDashboard(): Promise<void> {
    this.metrics.refreshNotification(OUTAGES_CHANGE_REASON);
    try {
      const result = await this.refresh.request(
        OUTAGES_CHANGE_REASON,
        "processing-outage-schedule-fetch",
      );
      if (result.published) {
        this.metrics.setRefreshAcknowledgement(
          result.version,
          Date.now() / 1000,
        );
      } else if (result.reason === "no-lease") {
        // A standby replica is not an error.
      } else {
        this.metrics.refreshNotificationError(OUTAGES_CHANGE_REASON);
      }
    } catch (error) {
      this.metrics.refreshNotificationError(OUTAGES_CHANGE_REASON);
      this.logger.warn(
        `Outage schedule dashboard refresh failed: ${(error as Error).message}`,
      );
    }
  }
}

/**
 * Mirrors the legacy `_as_id`: booleans are rejected, positive integers pass
 * through, and decimal strings convert to a positive integer.
 */
export function asId(value: unknown): number | null {
  if (typeof value === "boolean") return null;
  if (typeof value === "number" && value > 0) return value;
  if (typeof value === "string" && /^[0-9]+$/.test(value)) {
    const parsed = Number.parseInt(value, 10);
    return parsed > 0 ? parsed : null;
  }
  return null;
}
