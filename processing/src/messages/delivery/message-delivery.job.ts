import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../../config/processing.config.js";
import { MessagesRepository } from "../../database/repositories/messages.repository.js";
import { MESSAGE_DELIVERY_LEASE } from "../../tokens.js";
import { ProcessingLease } from "../../lease/processing-lease.service.js";
import { computeDeliveryId } from "./delivery-id.js";
import { MessageDeliveryService } from "./message-delivery.service.js";
import { MessageRenderService } from "./message-render.service.js";

/** Outcome of one delivery tick, for logs and tests. */
export interface DeliveryTickResult {
  /** Messages the Processor owns and that were due. */
  considered: number;
  sent: number;
  duplicates: number;
  failed: number;
  /** True when this replica skipped the tick for want of the lease. */
  skipped: boolean;
}

/**
 * The Processor's delivery tick for the messages it owns.
 *
 * The back-end tick renders and hands over `migrated=false`; this one renders
 * `migrated=true` with the ported generator and delivers through the same
 * {@link MessageDeliveryService}. Rendering still has one implementation and
 * delivery still has one owner per message.
 *
 * `@nestjs/schedule` is in-process, so every replica ticks; the
 * {@link ProcessingLease} makes the work single-writer. Delivery is idempotent
 * per `delivery_id`, so a lease transfer mid-tick cannot double-send.
 */
@Injectable()
export class MessageDeliveryJob {
  private readonly logger = new Logger(MessageDeliveryJob.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    @Inject(MESSAGE_DELIVERY_LEASE)
    private readonly lease: ProcessingLease,
    private readonly messages: MessagesRepository,
    private readonly render: MessageRenderService,
    private readonly delivery: MessageDeliveryService,
  ) {}

  /**
   * Builds the recurring task that drives the delivery interval.
   *
   * A `setInterval` rather than a cron expression, for the same reason the
   * snapshot job uses one: the cadence is a number of seconds.
   */
  schedule(
    intervalMs: number,
    run: () => Promise<DeliveryTickResult | null>,
  ): NodeJS.Timeout {
    const timer = setInterval(() => {
      void run();
    }, intervalMs);
    timer.unref?.();
    return timer;
  }

  /** Runs one delivery tick. */
  async run(): Promise<DeliveryTickResult> {
    const result: DeliveryTickResult = {
      considered: 0,
      sent: 0,
      duplicates: 0,
      failed: 0,
      skipped: false,
    };

    if (!this.config.capabilities.messageDelivery) {
      // The back-end owns delivery while the flag is off.
      result.skipped = true;
      return result;
    }

    if (!this.lease.isHolder && !(await this.lease.acquire())) {
      this.logger.warn("Skipping message delivery: lease not held");
      result.skipped = true;
      return result;
    }

    // The lease has a TTL shorter than a slow tick, so it is renewed for as
    // long as this tick runs: otherwise it would expire mid-tick and a second
    // replica could deliver the same `migrated=true` set concurrently.
    //
    // `start()` only arms the renewal loop — it does not take the lease, which
    // is why a standby that failed to acquire above never reaches this point.
    // `release()` is the caller's to call: the scheduler owns the lease between
    // ticks, and only a graceful shutdown should give it up.
    this.lease.start();
    try {
      return await this.deliverDue(result);
    } finally {
      this.lease.stopRenewing();
    }
  }

  /** Walks the due messages, recording one outcome per message. */
  private async deliverDue(
    result: DeliveryTickResult,
  ): Promise<DeliveryTickResult> {
    // Only the messages the Processor owns; the back-end tick has the
    // complementary `migrated=false` set, so exactly one sender is live per
    // message (#227).
    const messages = await this.messages.getMessages(false, true);

    for (const message of messages) {
      result.considered += 1;
      try {
        const item = await this.render.renderStored(message);
        if (item === null || !item.shouldSend) continue;
        if (item.nextSendTime.getTime() > Date.now()) continue;
        if (message.botId === null) {
          this.logger.warn(
            `Skipping message '${message.name ?? message.id}': no bot`,
          );
          continue;
        }

        const outcome = await this.delivery.deliver({
          deliveryId: computeDeliveryId(
            message.id,
            message.channelId ?? "",
            item.nextSendTime,
          ),
          messageId: message.id,
          botId: message.botId,
          channelId: message.channelId ?? "",
          content: item.message,
          scheduledAt: item.nextSendTime.toISOString(),
        });

        if (outcome.status === "duplicate") result.duplicates += 1;
        else result.sent += 1;
      } catch (error) {
        // One rejected message must not block the rest of the tick; the
        // delivery service has already recorded the failure.
        result.failed += 1;
        this.logger.warn(
          `Message delivery failed for '${message.name ?? message.id}': ${(error as Error).message}`,
        );
      }
    }

    this.logger.log(
      `Message delivery tick: considered=${result.considered} sent=${result.sent} duplicates=${result.duplicates} failed=${result.failed}`,
    );
    return result;
  }
}
