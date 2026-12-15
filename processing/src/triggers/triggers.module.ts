import { Module } from "@nestjs/common";
import { MetricsModule } from "../metrics/metrics.module.js";
import { ProcessingModule } from "../processing/processing.module.js";
import { RefreshController } from "./refresh.controller.js";
import { RefreshCoordinator } from "./refresh-coordinator.service.js";

@Module({
  imports: [ProcessingModule, MetricsModule],
  controllers: [RefreshController],
  providers: [RefreshCoordinator],
  exports: [RefreshCoordinator],
})
export class TriggersModule {}
