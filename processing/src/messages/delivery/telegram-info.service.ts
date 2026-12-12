import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../../config/processing.config.js";
import { BotsRepository } from "../../database/repositories/bots.repository.js";

/**
 * Read-only Telegram `getMe` / `getChat` lookups for admin enrichment.
 *
 * Mirrors `TelegramService.get_bot_info` / `get_chat_info` in the Python
 * back-end: both POST to `https://api.telegram.org/bot<token>/<method>` and
 * return `null` on any failure, which the caller turns into the legacy
 * `"Invalid … identifier"` placeholder. The bot token is resolved from the
 * `bots` collection by id, exactly as the Python `_bot_tokens` cache does.
 *
 * `fetchJson` is injectable so unit tests never touch the network.
 */
export type TelegramInfoFetchJson = (
  url: string,
  body: Record<string, unknown>,
) => Promise<unknown>;

export async function fetchTelegramJson(
  url: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Telegram request failed: HTTP ${response.status}`);
  }
  return response.json();
}

export interface TelegramBotInfo {
  username: string | null;
}

export interface TelegramChatInfo {
  title: string | null;
  username: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

@Injectable()
export class TelegramInfoService {
  private readonly logger = new Logger(TelegramInfoService.name);
  private readonly fetchJson: TelegramInfoFetchJson;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly bots: BotsRepository,
    // Optional so Nest does not try to inject the function type; tests pass
    // a fake fetch explicitly.
    @Optional() fetchJson?: TelegramInfoFetchJson,
  ) {
    this.fetchJson = fetchJson ?? fetchTelegramJson;
  }

  /**
   * Bot username via `getMe`, or null when the bot or Telegram is unavailable.
   *
   * `token` may be passed when the caller already has it (the bots list
   * does), skipping the repository lookup.
   */
  async getBotInfo(
    botId: string | null,
    token?: string | null,
  ): Promise<TelegramBotInfo | null> {
    const resolvedToken =
      token !== undefined ? token : await this.botToken(botId);
    if (resolvedToken === null) return null;
    try {
      const data = await this.fetchJson(
        `https://api.telegram.org/bot${resolvedToken}/getMe`,
        {},
      );
      if (!isRecord(data) || data.ok !== true || !isRecord(data.result)) {
        return null;
      }
      const username = data.result.username;
      return { username: typeof username === "string" ? username : null };
    } catch (error) {
      this.logger.warn(
        `Telegram getMe failed for bot ${botId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** Chat info via `getChat`, or null when unavailable. */
  async getChatInfo(
    chatId: string | null,
    botId: string | null,
    token?: string | null,
  ): Promise<TelegramChatInfo | null> {
    if (chatId === null) return null;
    const resolvedToken =
      token !== undefined ? token : await this.botToken(botId);
    if (resolvedToken === null) return null;
    try {
      const data = await this.fetchJson(
        `https://api.telegram.org/bot${resolvedToken}/getChat`,
        { chat_id: chatId },
      );
      if (!isRecord(data) || data.ok !== true || !isRecord(data.result)) {
        return null;
      }
      const title = data.result.title;
      const username = data.result.username;
      return {
        title: typeof title === "string" ? title : null,
        username: typeof username === "string" ? username : null,
      };
    } catch (error) {
      this.logger.warn(
        `Telegram getChat failed for chat ${chatId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private async botToken(botId: string | null): Promise<string | null> {
    if (botId === null) return null;
    const bot = await this.bots.getBot(botId);
    return bot?.token ?? null;
  }
}
