import { Global, Logger, Module } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { RedisClientType } from "redis";
import { processingConfig } from "../config/processing.config.js";
import { RedisModule } from "../infrastructure/redis/redis.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { MetricsService } from "../metrics/metrics.service.js";
import {
  LEASE_KEY,
  MESSAGE_DELIVERY_LEASE_KEY,
  PING_CHECK_LEASE_KEY,
  SHADOW_LEASE_KEY,
  CLEANUP_LEASE_KEY,
  DEYE_POLLING_LEASE_KEY,
  OUTAGE_SCHEDULE_LEASE_KEY,
} from "../shared.js";
import {
  CLEANUP_LEASE,
  DEYE_POLLING_LEASE,
  MESSAGE_DELIVERY_LEASE,
  OUTAGE_SCHEDULE_LEASE,
  PING_CHECK_LEASE,
  PROCESSING_LEASE,
  REDIS_WRITER,
} from "../tokens.js";
import { ProcessingLease } from "./processing-lease.service.js";

/** Which singleton job a lease fences; also the label its metrics carry. */
export type LeaseScope =
  | "Snapshot"
  | "Shadow"
  | "MessageDelivery"
  | "PingCheck"
  | "Cleanup"
  | "DeyePolling"
  | "OutageSchedule";

/**
 * Chooses the lease namespace for the configured mode.
 *
 * The key must match the namespace the instance writes to: the Lua write script
 * fences on the production lease key, so holding the shadow one after the
 * cutover would reject every publish as `lease-lost` while the instance still
 * reports `lease_held`.
 */
export function leaseKeyFor(publishEnabled: boolean): string {
  return publishEnabled ? LEASE_KEY : SHADOW_LEASE_KEY;
}

/** The snapshot fence's namespace, which follows the publish flag. */
export function snapshotLeaseScope(publishEnabled: boolean): LeaseScope {
  return publishEnabled ? "Snapshot" : "Shadow";
}

/**
 * Builds the provider for one lease.
 *
 * `scope` is passed explicitly rather than derived from the key: the message
 * delivery key is neither the snapshot nor the shadow one, and labelling it
 * from its shape would report it as a snapshot lease.
 */
export function leaseProvider(token: symbol, key: string, scope: LeaseScope) {
  return {
    provide: token,
    inject: [REDIS_WRITER, processingConfig.KEY, MetricsService],
    useFactory: (
      redis: RedisClientType,
      config: ConfigType<typeof processingConfig>,
      metrics: MetricsService,
    ) => {
      const logger = new Logger("ProcessingLease");
      const instanceId = `processing-${process.pid}-${randomUUID().slice(0, 8)}`;
      return new ProcessingLease(
        redis,
        {
          key,
          label: scope,
          instanceId,
          ttlSeconds: config.leaseTtlSeconds,
          renewIntervalSeconds: config.leaseRenewIntervalSeconds,
          onAcquired: () => {
            metrics.leaseAcquisition(scope);
          },
          onLost: () => {
            logger.warn(`${scope} lease lost by ${instanceId}`);
            metrics.leaseLoss(scope);
          },
        },
        metrics,
      );
    },
  };
}

// Global so every consumer of a fence shares one lease instance: the Deye
// polling job and the on-demand station-sync endpoint must contend on the
// same token, not on two instances with different instance ids.
@Global()
@Module({
  imports: [RedisModule, MetricsModule],
  providers: [
    // The snapshot key follows the publish flag, so its provider resolves the
    // key and the scope from configuration rather than being a static entry.
    {
      provide: PROCESSING_LEASE,
      inject: [REDIS_WRITER, processingConfig.KEY, MetricsService],
      useFactory: (
        redis: RedisClientType,
        config: ConfigType<typeof processingConfig>,
        metrics: MetricsService,
      ) =>
        leaseProvider(
          PROCESSING_LEASE,
          leaseKeyFor(config.publishEnabled),
          snapshotLeaseScope(config.publishEnabled),
        ).useFactory(redis, config, metrics),
    },
    // A separate fence: a slow Telegram call must not block snapshot builds,
    // and a snapshot rebuild must not delay delivery (#227).
    leaseProvider(
      MESSAGE_DELIVERY_LEASE,
      MESSAGE_DELIVERY_LEASE_KEY,
      "MessageDelivery",
    ),
    // A third fence: the 30s ping tick is a singleton job of its own, so a slow
    // Mongo read must not stall snapshot builds or delivery (#221).
    leaseProvider(PING_CHECK_LEASE, PING_CHECK_LEASE_KEY, "PingCheck"),
    // A fourth fence: the daily cleanup is a singleton job of its own (#220).
    leaseProvider(CLEANUP_LEASE, CLEANUP_LEASE_KEY, "Cleanup"),
    // A fifth fence: the Deye polling tick is a singleton job of its own (#219).
    leaseProvider(DEYE_POLLING_LEASE, DEYE_POLLING_LEASE_KEY, "DeyePolling"),
    // A sixth fence: the outage schedule fetch is a singleton job of its own (#226).
    leaseProvider(
      OUTAGE_SCHEDULE_LEASE,
      OUTAGE_SCHEDULE_LEASE_KEY,
      "OutageSchedule",
    ),
  ],
  exports: [
    PROCESSING_LEASE,
    MESSAGE_DELIVERY_LEASE,
    PING_CHECK_LEASE,
    CLEANUP_LEASE,
    DEYE_POLLING_LEASE,
    OUTAGE_SCHEDULE_LEASE,
  ],
})
export class LeaseModule {}
