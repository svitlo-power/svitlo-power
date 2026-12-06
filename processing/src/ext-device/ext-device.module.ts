import { Module } from "@nestjs/common";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { RedisModule } from "../infrastructure/redis/redis.module.js";
import { LeaseModule } from "../lease/lease.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { ShadowModule } from "../shadow/shadow.module.js";
import { TriggersModule } from "../triggers/triggers.module.js";
import { PingCheckJob } from "./ping-check.job.js";

/**
 * Everything the ext-device ping check needs.
 *
 * Imported by the scheduler, which owns the 30-second cadence; the job itself
 * holds the {@link PING_CHECK_LEASE} that makes the tick single-writer, and
 * compares against the legacy rows while shadow mode is on (#221).
 *
 * `TriggersModule` is imported so a grid-state change can rebuild the dashboard
 * snapshot through the same coalescing `RefreshCoordinator` the HTTP trigger
 * uses, exactly as the legacy job's inline `refresh_and_publish()` did.
 */
@Module({
  imports: [
    RepositoriesModule,
    RedisModule,
    LeaseModule,
    MetricsModule,
    ShadowModule,
    TriggersModule,
  ],
  providers: [PingCheckJob],
  exports: [PingCheckJob],
})
export class ExtDeviceModule {}
