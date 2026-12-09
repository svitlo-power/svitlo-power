import { Module } from "@nestjs/common";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { RedisModule } from "../infrastructure/redis/redis.module.js";
import { LeaseModule } from "../lease/lease.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { TriggersModule } from "../triggers/triggers.module.js";
import { OutageScheduleFetchJob } from "./outage-schedule-fetch.job.js";

/**
 * Everything the outage schedule fetch needs.
 *
 * Imported by the scheduler, which owns the 5-minute cadence; the job itself
 * holds the {@link OUTAGE_SCHEDULE_LEASE} that makes the tick single-writer
 * (#226). `TriggersModule` is imported so a schedule update can rebuild the
 * dashboard snapshot through the same coalescing `RefreshCoordinator` the
 * HTTP trigger uses, exactly as the legacy job's inline
 * `refresh_and_publish()` did.
 */
@Module({
  imports: [
    RepositoriesModule,
    RedisModule,
    LeaseModule,
    MetricsModule,
    TriggersModule,
  ],
  providers: [OutageScheduleFetchJob],
  exports: [OutageScheduleFetchJob],
})
export class OutagesModule {}
