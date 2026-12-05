import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageSenderRegistry } from "../src/messages/delivery/message-sender-registry.js";
import {
  MessageSendError,
  type MessageSender,
  type MessageTarget,
  type TelegramTarget,
} from "../src/messages/delivery/message-sender.js";
import {
  TelegramSendError,
  TelegramSender,
} from "../src/messages/delivery/telegram-sender.js";

/**
 * The channel seam.
 *
 * Delivery is not Telegram-specific: the same rendered content is expected to
 * go to push. These cases pin the contract a second channel has to satisfy, so
 * adding push is an implementation plus a registry entry.
 */

/** A stand-in for a future push sender. */
class RecordingPushSender implements MessageSender {
  readonly channel = "push" as never;

  readonly sent: { target: MessageTarget; content: string }[] = [];

  send(target: MessageTarget, content: string): Promise<void> {
    this.sent.push({ target, content });
    return Promise.resolve();
  }
}

/** The sender under test, with a bounded channel timeout. */
function sender(): TelegramSender {
  return new TelegramSender({
    telegramTimeoutMs: 10_000,
  } as never);
}

test("the Telegram sender declares its channel", () => {
  assert.equal(sender().channel, "telegram");
});

test("the registry resolves a sender by channel", () => {
  const telegram = sender();
  const registry = new MessageSenderRegistry([telegram]);

  assert.equal(registry.senderFor("telegram"), telegram);
  assert.equal(registry.supports("telegram"), true);
  assert.deepEqual(registry.channels, ["telegram"]);
});

test("an unregistered channel fails loudly", () => {
  // Falling back to a default would send a push target down the Telegram path,
  // which is a data leak rather than a degraded mode.
  const registry = new MessageSenderRegistry([]);

  assert.equal(registry.supports("telegram"), false);
  assert.throws(
    () => registry.senderFor("telegram"),
    /no message sender registered for channel 'telegram'/,
  );
});

test("a second channel is a registry entry, not a delivery change", () => {
  const push = new RecordingPushSender();
  // Cast through the registry's own type: a real push channel means adding
  // "push" to `MessageChannel`, which is a deliberate contract change.
  const registry = new MessageSenderRegistry([
    sender(),
    push as unknown as MessageSender<TelegramTarget>,
  ]);

  assert.equal(
    registry.senderFor("push" as never),
    push as unknown as MessageSender<TelegramTarget>,
  );
  assert.equal(registry.channels.length, 2);
});

test("the interface hands over a target and content only", async () => {
  const telegram = sender();
  const target: TelegramTarget = {
    channel: "telegram",
    botToken: "tok",
    chatId: "42",
  };

  // A sender is called with exactly these two things: no repository, no
  // credential lookup, nothing channel-specific leaks into the caller.
  assert.equal(telegram.send.length, 2);
  assert.equal(target.botToken, "tok");
});

test("a channel failure carries its upstream status", () => {
  const error = new MessageSendError("telegram", 502, "upstream down");

  assert.equal(error.channel, "telegram");
  assert.equal(error.status, 502);
  // The retained Telegram-specific type stays catchable.
  const telegramError = new TelegramSendError(400, "bad request");
  assert.ok(telegramError instanceof MessageSendError);
  assert.equal(telegramError.channel, "telegram");
  assert.equal(telegramError.status, 400);
});

/**
 * The sender is pinned to the legacy request: `TelegramService.send_message`
 * posts form fields with `parse_mode=markdown`, and a migrated message has to
 * render the same markup.
 */
test("the sender posts the legacy sendMessage form", async () => {
  const original = globalThis.fetch;
  const captured: { url: string; body: string }[] = [];
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    captured.push({ url: String(input), body: String(init?.body ?? "") });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  try {
    await sender().send(
      { channel: "telegram", botToken: "tok", chatId: "42" },
      "**bold**",
    );
  } finally {
    globalThis.fetch = original;
  }

  const requested = captured[0];
  assert.ok(requested, "the sender must issue one request");
  assert.equal(requested.url, "https://api.telegram.org/bottok/sendMessage");
  const body = new URLSearchParams(requested.body);
  assert.equal(body.get("chat_id"), "42");
  assert.equal(body.get("text"), "**bold**");
  assert.equal(body.get("parse_mode"), "markdown");
});

test("a non-2xx response raises with its status", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("nope", { status: 400 })) as typeof fetch;

  try {
    await assert.rejects(
      sender().send(
        { channel: "telegram", botToken: "tok", chatId: "42" },
        "x",
      ),
      (error: unknown) =>
        error instanceof TelegramSendError && error.status === 400,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("a hung channel call is bounded by the configured timeout", async () => {
  // Without a bound the call would hold the delivery tick — and the lease it
  // renews — open indefinitely.
  const original = globalThis.fetch;
  let received: AbortSignal | undefined;
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    received = init?.signal ?? undefined;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new Error("The operation was aborted"));
      });
    });
  }) as typeof fetch;

  try {
    await assert.rejects(
      new TelegramSender({ telegramTimeoutMs: 5 } as never).send(
        { channel: "telegram", botToken: "tok", chatId: "42" },
        "x",
      ),
      TelegramSendError,
    );
  } finally {
    globalThis.fetch = original;
  }

  assert.ok(received, "the request must carry an abort signal");
  assert.equal(received?.aborted, true);
});
