import { Module } from "@nestjs/common";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { MessageDeliveryModule } from "../messages/delivery/message-delivery.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { StationsModule } from "../stations/stations.module.js";
import { TriggersModule } from "../triggers/triggers.module.js";
import { AdminMutationController } from "./admin-mutation.controller.js";
import { AdminMutationService } from "./admin-mutation.service.js";
import { AdminReadController } from "./admin-read.controller.js";
import { AdminReadService } from "./admin-read.service.js";
import { InternalReadController } from "./internal-read.controller.js";
import { MessageDeliverController } from "./message-deliver.controller.js";
import { MessagePreviewController } from "./message-preview.controller.js";
import { MessagePreviewService } from "./message-preview.service.js";
import { PushDevicesController } from "./push-devices.controller.js";
import { StationSyncController } from "./station-sync.controller.js";

/**
 * The Phase 6 `/internal/v1` surface.
 *
 * Importing this module is what puts the routes on the application. It is
 * additive: no existing route changes and nothing is cut over.
 *
 * `MessageDeliveryModule` is shared with the scheduler's delivery tick, so the
 * endpoint and the tick use one renderer and one delivery path.
 */
@Module({
  imports: [
    RepositoriesModule,
    MetricsModule,
    MessageDeliveryModule,
    StationsModule,
    TriggersModule,
  ],
  controllers: [
    InternalReadController,
    AdminReadController,
    AdminMutationController,
    MessagePreviewController,
    MessageDeliverController,
    StationSyncController,
    PushDevicesController,
  ],
  providers: [MessagePreviewService, AdminReadService, AdminMutationService],
})
export class InternalApiModule {}
