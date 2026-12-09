import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { MetricsModule } from "../metrics/metrics.module.js";
import { MessageDeliveryModule } from "../messages/delivery/message-delivery.module.js";
import { ExtDeviceModule } from "../ext-device/ext-device.module.js";
import { ProcessingModule } from "../processing/processing.module.js";
import { LeaseModule } from "../lease/lease.module.js";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { MessageDeliveryScheduler } from "./message-delivery.scheduler.js";
import { PingCheckScheduler } from "./ping-check.scheduler.js";
import { SnapshotReconciliationJob } from "./jobs/snapshot-reconciliation.job.js";
import { CleanupJob } from "./jobs/cleanup.job.js";
import { DeyePollingJob } from "./jobs/deye-polling.job.js";
import { SchedulerService } from "./scheduler.service.js";
import { CleanupScheduler } from "./cleanup.scheduler.js";
import { DeyePollingScheduler } from "./deye-polling.scheduler.js";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    MetricsModule,
    ProcessingModule,
    MessageDeliveryModule,
    ExtDeviceModule,
    LeaseModule,
    RepositoriesModule,
  ],
  providers: [
    SnapshotReconciliationJob,
    SchedulerService,
    MessageDeliveryScheduler,
    PingCheckScheduler,
    CleanupJob,
    CleanupScheduler,
    DeyePollingJob,
    DeyePollingScheduler,
  ],
  exports: [
    SchedulerService,
    MessageDeliveryScheduler,
    PingCheckScheduler,
    CleanupScheduler,
    DeyePollingScheduler,
  ],
})
export class SchedulerModule {}
