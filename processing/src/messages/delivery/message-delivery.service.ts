import { Injectable, Logger } from "@nestjs/common";
import { BotsRepository } from "../../database/repositories/bots.repository.js";
import { MessagesRepository } from "../../database/repositories/messages.repository.js";
import { MessageDeliveriesRepository } from "../../database/repositories/message-deliveries.repository.js";
import { MetricsService } from "../../metrics/metrics.service.js";
import { MessageSenderRegistry } from "./message-sender-registry.js";
import type { TelegramTarget } from "./message-sender.js";
import type { DeliverInput, DeliverOutcome } from "./delivery-types.js";

/**
 * Owns the send and the dedup record.
 *
 * Delivery has exactly one owner per message (the back-end tick hands over
 * `migrated=false`, this service's job renders `migrated=true`) and rendering
 * has exactly one implementation. Nothing here evaluates a template, so preview
 * and delivery cannot diverge.
 *
 * The claim is what makes a retry safe: a duplicate `delivery_id` is not an
 * error, and the record lives in Mongo so it survives a Redis flush. A failed
 * attempt is re-opened by the next claim, so a transient channel outage is
 * retried rather than dropped.
 */
@Injectable()
export class MessageDeliveryService {
  private readonly logger = new Logger(MessageDeliveryService.name);

  constructor(
    private readonly deliveries: MessageDeliveriesRepository,
    private readonly bots: BotsRepository,
    private readonly messages: MessagesRepository,
    private readonly senders: MessageSenderRegistry,
    private readonly metrics: MetricsService,
  ) {}

  async deliver(request: DeliverInput): Promise<DeliverOutcome> {
    const startedAt = process.hrtime.bigint();
    const scheduledAt = new Date(request.scheduledAt);

    if (Number.isNaN(scheduledAt.getTime())) {
      // An unparseable tick would persist an invalid `scheduled_at`, so the
      // request is refused before it can claim a `delivery_id`.
      throw new TelegramDeliveryError(
        request.deliveryId,
        `scheduledAt is not a valid date: ${request.scheduledAt}`,
      );
    }

    const claim = await this.deliveries.claim({
      deliveryId: request.deliveryId,
      messageId: request.messageId ?? "",
      channelId: request.channelId,
      scheduledAt,
    });

    if (!claim.claimed) {
      // Not an error: the tick that created this row already sent, or is still
      // sending.
      this.metrics.messageDelivery("duplicate");
      this.observeDuration(startedAt);
      return {
        success: true,
        deliveryId: request.deliveryId,
        status: "duplicate",
        // A row that is still `pending` has not been sent yet: reporting the
        // claim time as `lastSentTime` would make the back-end stamp a
        // `last_sent_time` for a message that never went out, shifting the
        // next tick earlier. `new Date()` keeps the caller's own clock.
        lastSentTime: (
          claim.delivery.sentAt ??
          (claim.delivery.status === "pending"
            ? new Date()
            : claim.delivery.createdAt)
        ).toISOString(),
      };
    }

    const bot = await this.bots.getBot(request.botId);
    if (bot?.token === null || bot?.token === undefined) {
      // The row is marked failed so a later tick can retry once the bot has a
      // token; a permanent condition is reported rather than swallowed.
      await this.deliveries.markFailed(
        request.deliveryId,
        `bot ${request.botId} has no token`,
      );
      this.metrics.messageDelivery("failed");
      this.observeDuration(startedAt);
      // A 502, like any other channel failure: the back-end can tell a
      // rejected message from an unreachable Processor and retry on the next
      // tick, and a bare `Error` would surface as a 500 instead.
      throw new TelegramDeliveryError(
        request.deliveryId,
        `bot ${request.botId} has no token`,
      );
    }

    try {
      const sentAt = new Date();
      const target: TelegramTarget = {
        channel: "telegram",
        botToken: bot.token,
        chatId: request.channelId,
      };
      // Resolved by channel, so push is a registry entry rather than a change
      // here.
      await this.senders
        .senderFor<TelegramTarget>("telegram")
        .send(target, request.content);
      await this.deliveries.markSent(request.deliveryId, sentAt);
      // Stamped on a successful send, so a rollback to the legacy in-process
      // send does not re-send the same tick (#227).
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
      // A 502 keeps the upstream channel status in the body, so the back-end
      // can tell a rejected message from an unreachable Processor. The cause is
      // preserved so the controller can read `MessageSendError.status` rather
      // than dropping the number the channel reported.
      throw new TelegramDeliveryError(request.deliveryId, reason, {
        cause: error,
      });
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
 * An upstream channel failure.
 *
 * Distinct from a Processor fault: the endpoint answers `502` for this, which
 * the back-end logs and retries on the next tick — safe, because the claim is
 * idempotent.
 */
export class TelegramDeliveryError extends Error {
  constructor(
    public readonly deliveryId: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "TelegramDeliveryError";
  }
}
