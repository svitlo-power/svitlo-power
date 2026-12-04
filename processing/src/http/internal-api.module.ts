import { Module } from "@nestjs/common";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { TelegramSender } from "../messages/delivery/telegram-sender.js";
import { InternalReadController } from "./internal-read.controller.js";
import { MessageDeliverController } from "./message-deliver.controller.js";
import { MessageDeliverService } from "./message-deliver.service.js";
import { MessagePreviewController } from "./message-preview.controller.js";
import { MessagePreviewService } from "./message-preview.service.js";

/**
 * The Phase 6 `/internal/v1` surface.
 *
 * Importing this module is what puts the routes on the application. It is
 * additive: no existing route changes and nothing is cut over.
 */
@Module({
  imports: [RepositoriesModule, MetricsModule],
  controllers: [
    InternalReadController,
    MessagePreviewController,
    MessageDeliverController,
  ],
  providers: [MessagePreviewService, MessageDeliverService, TelegramSender],
})
export class InternalApiModule {}
