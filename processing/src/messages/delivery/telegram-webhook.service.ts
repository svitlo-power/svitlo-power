import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../../config/processing.config.js";
import { fetchTelegramJson } from "./telegram-info.service.js";

/**
 * Telegram webhook (un)registration for bot mutations (Phase 6.2b, #218).
 *
 * Mirrors `TelegramService.add_bot` / `remove_bot` in the Python back-end:
 * `setWebhook` with `{url}` when the hook is enabled, `deleteWebhook`
 * otherwise. Failures are logged and swallowed exactly as the legacy code
 * does — a Telegram outage must not fail the admin write that triggered it.
 *
 * The hook URL is `{TG_HOOK_BASE_URL}api/tg/callback/{botId}`; the callback
 * route itself stays on the back-end (it replies to chats and records chat
 * requests), so only the registration call moves here.
 */
export type TelegramWebhookFetchJson = (
  url: string,
  body: Record<string, unknown>,
) => Promise<unknown>;

@Injectable()
export class TelegramWebhookService {
  private readonly logger = new Logger(TelegramWebhookService.name);
  private readonly fetchJson: TelegramWebhookFetchJson;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    // Optional so Nest does not try to inject the function type; tests pass
    // a fake fetch explicitly.
    @Optional() fetchJson?: TelegramWebhookFetchJson,
  ) {
    this.fetchJson = fetchJson ?? fetchTelegramJson;
  }

  /** Registers or unregisters the webhook for one bot token. */
  async syncWebhook(
    botId: string,
    token: string | null,
    hookEnabled: boolean,
  ): Promise<void> {
    if (token === null) return;
    const method = hookEnabled ? "setWebhook" : "deleteWebhook";
    const body: Record<string, unknown> = hookEnabled
      ? { url: `${this.config.tgHookBaseUrl}api/tg/callback/${botId}` }
      : {};
    try {
      await this.fetchJson(
        `https://api.telegram.org/bot${token}/${method}`,
        body,
      );
    } catch (error) {
      this.logger.error(
        `Telegram ${method} failed for bot ${botId}: ${(error as Error).message}`,
      );
    }
  }
}
