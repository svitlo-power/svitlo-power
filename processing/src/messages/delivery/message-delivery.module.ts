import { Module } from "@nestjs/common";
import { MessageDeliveryJob } from "./message-delivery.job.js";
import { MessageDeliveryService } from "./message-delivery.service.js";
import { MessageRenderService } from "./message-render.service.js";
import { MessageSenderRegistry } from "./message-sender-registry.js";
import { TelegramInfoService } from "./telegram-info.service.js";
import { TelegramSender } from "./telegram-sender.js";
import { TelegramWebhookService } from "./telegram-webhook.service.js";
import { MetricsModule } from "../../metrics/metrics.module.js";
import { RepositoriesModule } from "../../database/repositories/repositories.module.js";
import { MESSAGE_SENDERS } from "../../tokens.js";

/**
 * Everything the Processor needs to render and deliver a message.
 *
 * Imported by both the HTTP surface (the deliver endpoint) and the scheduler
 * (the delivery tick), so the two share one renderer and one delivery path.
 *
 * `MESSAGE_SENDERS` is the channel registry: adding push means adding a
 * provider to that array, and the delivery path resolves a sender by channel
 * instead of naming one.
 */
@Module({
  imports: [RepositoriesModule, MetricsModule],
  providers: [
    MessageRenderService,
    TelegramSender,
    TelegramInfoService,
    TelegramWebhookService,
    {
      provide: MESSAGE_SENDERS,
      inject: [TelegramSender],
      useFactory: (telegram: TelegramSender) => [telegram],
    },
    MessageSenderRegistry,
    MessageDeliveryService,
    MessageDeliveryJob,
  ],
  exports: [
    MessageRenderService,
    MessageSenderRegistry,
    MessageDeliveryService,
    MessageDeliveryJob,
    TelegramSender,
    TelegramInfoService,
    TelegramWebhookService,
  ],
})
export class MessageDeliveryModule {}
