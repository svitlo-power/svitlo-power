import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../config/processing.config.js";
import { BotsRepository } from "../database/repositories/bots.repository.js";
import { MessagesRepository } from "../database/repositories/messages.repository.js";
import { MessageDeliveriesRepository } from "../database/repositories/message-deliveries.repository.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { TelegramSender } from "../messages/delivery/telegram-sender.js";
import type {
  MessageDeliverRequestDto,
  MessageDeliverResponseDto,
} from "./message-deliver.dto.js";

/** What the endpoint tells the caller about one delivery. */
export type DeliverOutcome = MessageDeliverResponseDto;

/**
 * Owns message delivery: claim, send, record.
 *
 * Delivery has exactly one owner (this service, fenced by the existing
 * `ProcessingLease` at the job level) and rendering has exactly one
 * implementation (the back-end's legacy generator). Nothing here evaluates a
 * template, so preview and delivery cannot diverge.
 *
 * The claim is what makes a retry safe: a duplicate `delivery_id` answers
 * `status: duplicate` with the original `lastSentTime` instead of sending
 * again, and the record lives in Mongo so it survives a Redis flush.
 */
@Injectable()
export class MessageDeliverService {
  private readonly logger = new Logger(MessageDeliverService.name);

  constructor(
    private readonly deliveries: MessageDeliveriesRepository,
    private readonly bots: BotsRepository,
    private readonly messages: MessagesRepository,
    private readonly telegram: TelegramSender,
    private readonly metrics: MetricsService,
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
  ) {}

  async deliver(request: MessageDeliverRequestDto): Promise<DeliverOutcome> {
    const startedAt = process.hrtime.bigint();
    const scheduledAt = new Date(request.scheduledAt);

    const claim = await this.deliveries.claim({
      deliveryId: request.deliveryId,
      messageId: request.messageId ?? "",
      channelId: request.channelId,
      scheduledAt,
    });

    if (!claim.claimed) {
      // Not an error: the tick that created this row already sent, or is still
      // sending. The original timestamp is what the back-end stamps.
      this.metrics.messageDelivery("duplicate");
      this.observeDuration(startedAt);
      return {
        success: true,
        deliveryId: request.deliveryId,
        status: "duplicate",
        lastSentTime: (
          claim.delivery.sentAt ?? claim.delivery.createdAt
        ).toISOString(),
      };
    }

    const bot = await this.bots.getBot(request.botId);
    if (bot?.token === null || bot?.token === undefined) {
      // The claim is released as failed so a later tick can retry once the bot
      // has a token; a permanent condition is reported to the caller as an
      // upstream failure rather than silently swallowed.
      await this.deliveries.markFailed(
        request.deliveryId,
        `bot ${request.botId} has no token`,
      );
      this.metrics.messageDelivery("failed");
      this.observeDuration(startedAt);
      throw new Error(`bot ${request.botId} has no token`);
    }

    try {
      const sentAt = new Date();
      await this.telegram.sendMessage(
        bot.token,
        request.channelId,
        request.content,
      );
      await this.deliveries.markSent(request.deliveryId, sentAt);
      // Stamped by the Processor on a successful send, so a rollback to the
      // legacy in-process send does not re-send the same tick (#227).
      if (request.messageId) {
        await this.messages.setLastSent(request.messageId);
      }
      this.metrics.messageDelivery("sent");
      this.logger.log(
        `Message delivered: delivery_id=${request.deliveryId} message_id=${request.messageId ?? "-"}`,
      );
      return {
        success: true,
        deliveryId: request.deliveryId,
        status: "sent",
        lastSentTime: sentAt.toISOString(),
      };
    } catch (error) {
      const reason = (error as Error).message;
      await this.deliveries.markFailed(request.deliveryId, reason);
      this.metrics.messageDelivery("failed");
      this.logger.warn(
        `Message delivery failed: delivery_id=${request.deliveryId}: ${reason}`,
      );
      // A 502 keeps the upstream Telegram status in the body, so the back-end
      // can tell a rejected message from an unreachable Processor.
      throw new TelegramDeliveryError(request.deliveryId, reason);
    } finally {
      this.observeDuration(startedAt);
    }
  }

  private observeDuration(startedAt: bigint): void {
    this.metrics.observeMessageDeliveryDuration(
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );
  }
}

/**
 * An upstream Telegram failure.
 *
 * Distinct from a Processor fault: the endpoint answers `502` for this, which
 * the back-end logs and retries on the next tick — safe, because the claim is
 * idempotent.
 */
export class TelegramDeliveryError extends Error {
  constructor(
    public readonly deliveryId: string,
    message: string,
  ) {
    super(message);
    this.name = "TelegramDeliveryError";
  }
}
