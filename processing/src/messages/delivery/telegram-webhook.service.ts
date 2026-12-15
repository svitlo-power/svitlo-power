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

  /**
   * Registers or unregisters the webhook for one bot token.
   *
   * Returns whether Telegram's state now matches the DB: `true` when the
   * call succeeded (or there is nothing to sync), `false` when registration
   * was skipped or rejected. Failures are still swallowed — a Telegram
   * outage must not fail the admin write — but the caller logs the outcome
   * so a diverged webhook is visible to the parity check.
   */
  async syncWebhook(
    botId: string,
    token: string | null,
    hookEnabled: boolean,
  ): Promise<boolean> {
    if (token === null) return true;
    // Without a configured base URL there is no valid callback URL to
    // register; skip setWebhook (deleteWebhook needs no URL) instead of
    // sending Telegram a relative one it will reject.
    if (hookEnabled && !this.config.tgHookBaseUrl) {
      this.logger.warn(
        `TG_HOOK_BASE_URL is not configured; skipping webhook registration for bot ${botId}`,
      );
      return false;
    }
    const method = hookEnabled ? "setWebhook" : "deleteWebhook";
    const body: Record<string, unknown> = hookEnabled
      ? { url: `${this.config.tgHookBaseUrl}api/tg/callback/${botId}` }
      : {};
    try {
      const result = await this.fetchJson(
        `https://api.telegram.org/bot${token}/${method}`,
        body,
      );
      // Telegram answers HTTP 200 with {ok: false, description} for e.g. a
      // bad URL or token; surface that instead of treating it as success.
      const payload = result as { ok?: unknown; description?: unknown } | null;
      if (payload?.ok !== true) {
        const description =
          typeof payload?.description === "string"
            ? payload.description
            : "no description";
        this.logger.error(
          `Telegram ${method} failed for bot ${botId}: ${description}`,
        );
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error(
        `Telegram ${method} failed for bot ${botId}: ${(error as Error).message}`,
      );
      return false;
    }
  }
}
