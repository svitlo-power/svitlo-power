import assert from "node:assert/strict";
import { test } from "node:test";
import { TelegramWebhookService } from "../src/messages/delivery/telegram-webhook.service.js";

/**
 * Telegram webhook sync tests (#218 review): an empty TG_HOOK_BASE_URL
 * skips setWebhook, and Telegram's HTTP-200 `{ok: false}` answers are
 * treated as failures (logged, swallowed) rather than successes.
 */

function makeService(
  fetchJson: (url: string, body: Record<string, unknown>) => Promise<unknown>,
  tgHookBaseUrl = "https://hooks.example.com/",
) {
  return new TelegramWebhookService(
    { tgHookBaseUrl } as never,
    fetchJson as never,
  );
}

test("setWebhook is skipped when TG_HOOK_BASE_URL is empty", async () => {
  const calls: string[] = [];
  const service = makeService(async (url) => {
    calls.push(url);
    return { ok: true };
  }, "");

  await service.syncWebhook("bot-1", "token", true);
  assert.deepEqual(calls, []);

  // deleteWebhook needs no URL and still runs.
  await service.syncWebhook("bot-1", "token", false);
  assert.deepEqual(calls, ["https://api.telegram.org/bottoken/deleteWebhook"]);
});

test("setWebhook posts the callback URL when configured", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const service = makeService(async (url, body) => {
    calls.push([url, body]);
    return { ok: true };
  });

  await service.syncWebhook("bot-1", "token", true);

  assert.deepEqual(calls, [
    [
      "https://api.telegram.org/bottoken/setWebhook",
      { url: "https://hooks.example.com/api/tg/callback/bot-1" },
    ],
  ]);
});

test("an ok:false Telegram answer is logged and swallowed, not thrown", async () => {
  const service = makeService(async () => ({
    ok: false,
    description: "Bad Request: bad webhook: URL host is empty",
  }));

  await service.syncWebhook("bot-1", "token", true);
});

test("a null token is a no-op", async () => {
  const calls: string[] = [];
  const service = makeService(async (url) => {
    calls.push(url);
    return { ok: true };
  });

  await service.syncWebhook("bot-1", null, true);
  assert.deepEqual(calls, []);
});
