import { Module } from "@nestjs/common";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { RedisModule } from "../infrastructure/redis/redis.module.js";
import { LeaseModule } from "../lease/lease.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { PingCheckJob } from "./ping-check.job.js";

/**
 * Everything the ext-device ping check needs.
 *
 * Imported by the scheduler, which owns the 30-second cadence; the job itself
 * holds the {@link PING_CHECK_LEASE} that makes the tick single-writer.
 */
@Module({
  imports: [RepositoriesModule, RedisModule, LeaseModule, MetricsModule],
  providers: [PingCheckJob],
  exports: [PingCheckJob],
})
export class ExtDeviceModule {}
