import { Module } from "@nestjs/common";
import { LeaseModule } from "../../lease/lease.module.js";
import { MessageDeliveryJob } from "./message-delivery.job.js";
import { MessageDeliveryService } from "./message-delivery.service.js";
import { MessageRenderService } from "./message-render.service.js";
import { TelegramSender } from "./telegram-sender.js";
import { MetricsModule } from "../../metrics/metrics.module.js";
import { RepositoriesModule } from "../../database/repositories/repositories.module.js";

/**
 * Everything the Processor needs to render and deliver a message.
 *
 * Imported by both the HTTP surface (the deliver endpoint) and the scheduler
 * (the delivery tick), so the two share one renderer and one delivery path.
 */
@Module({
  imports: [RepositoriesModule, LeaseModule, MetricsModule],
  providers: [
    MessageRenderService,
    MessageDeliveryService,
    MessageDeliveryJob,
    TelegramSender,
  ],
  exports: [
    MessageRenderService,
    MessageDeliveryService,
    MessageDeliveryJob,
    TelegramSender,
  ],
})
export class MessageDeliveryModule {}
