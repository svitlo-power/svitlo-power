import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { MetricsModule } from "../metrics/metrics.module.js";
import { MessageDeliveryModule } from "../messages/delivery/message-delivery.module.js";
import { ExtDeviceModule } from "../ext-device/ext-device.module.js";
import { ProcessingModule } from "../processing/processing.module.js";
import { MessageDeliveryScheduler } from "./message-delivery.scheduler.js";
import { PingCheckScheduler } from "./ping-check.scheduler.js";
import { SnapshotReconciliationJob } from "./jobs/snapshot-reconciliation.job.js";
import { SchedulerService } from "./scheduler.service.js";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    MetricsModule,
    ProcessingModule,
    MessageDeliveryModule,
    ExtDeviceModule,
  ],
  providers: [
    SnapshotReconciliationJob,
    SchedulerService,
    MessageDeliveryScheduler,
    PingCheckScheduler,
  ],
  exports: [SchedulerService, MessageDeliveryScheduler, PingCheckScheduler],
})
export class SchedulerModule {}
