import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../../config/processing.config.js";
import {
  MessageSendError,
  type MessageSender,
  type TelegramTarget,
} from "./message-sender.js";

/**
 * Telegram Bot API failure carrying the upstream HTTP status.
 *
 * Retained so callers that already catch it keep working; the
 * channel-agnostic {@link MessageSendError} is the type the delivery path uses.
 */
export class TelegramSendError extends MessageSendError {
  constructor(status: number, message: string) {
    super("telegram", status, message);
    this.name = "TelegramSendError";
  }
}

/**
 * Plain HTTPS `sendMessage`, matching `TelegramService.send_message`.
 *
 * No SDK: the legacy sender posts `chat_id`, `text` and `parse_mode=markdown`
 * to `https://api.telegram.org/bot<token>/sendMessage`, and this keeps that
 * request the same so a migrated message renders the same markup.
 *
 * A non-2xx or a network failure raises rather than returning a falsy value:
 * the caller has to know whether to mark the delivery sent.
 */
@Injectable()
export class TelegramSender implements MessageSender<TelegramTarget> {
  readonly channel = "telegram" as const;

  private readonly logger = new Logger(TelegramSender.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
  ) {}

  send(target: TelegramTarget, content: string): Promise<void> {
    return this.sendMessage(target.botToken, target.chatId, content);
  }

  async sendMessage(
    botToken: string,
    chatId: string,
    text: string,
  ): Promise<void> {
    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const body = new URLSearchParams({
      chat_id: chatId,
      text,
      parse_mode: "markdown",
    });

    let response: Response;
    try {
      // A bounded send: without a timeout a hung Telegram call would hold the
      // delivery tick (and the lease it renews) open indefinitely.
      response = await fetch(url, {
        method: "POST",
        body,
        signal: AbortSignal.timeout(this.config.telegramTimeoutMs),
      });
    } catch (error) {
      const reason = (error as Error).message;
      this.logger.warn(`Telegram sendMessage failed: ${reason}`);
      throw new TelegramSendError(0, reason);
    }

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 200);
      this.logger.warn(
        `Telegram sendMessage returned ${response.status}: ${detail}`,
      );
      throw new TelegramSendError(
        response.status,
        `Telegram returned ${response.status}: ${detail}`,
      );
    }
  }
}
