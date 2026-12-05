import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageDeliverRequestDto } from "../src/http/message-deliver.dto.js";
import {
  MessageDeliveryService,
  TelegramDeliveryError,
} from "../src/messages/delivery/message-delivery.service.js";
import {
  TelegramSendError,
  TelegramSender,
} from "../src/messages/delivery/telegram-sender.js";

/**
 * Delivery behaviour.
 *
 * The endpoint owns the send and the dedup record: rendering stays on the
 * back-end, so nothing here evaluates a template. The cases that matter are the
 * ones the acceptance criteria name — a forced retry must not double-send, and a
 * failed send must be reported rather than recorded as sent.
 */

const DELIVERY_ID = "0123456789abcdef";
const MESSAGE_ID = "507f1f77bcf86cd799439099";
const BOT_ID = "507f1f77bcf86cd799439001";

function request(
  overrides: Partial<MessageDeliverRequestDto> = {},
): MessageDeliverRequestDto {
  return {
    deliveryId: DELIVERY_ID,
    messageId: MESSAGE_ID,
    botId: BOT_ID,
    channelId: "42",
    content: "Hello",
    scheduledAt: "2026-12-04T19:00:00.000Z",
    ...overrides,
  };
}

/** What a stubbed `claim` answers with. */
type ClaimOutcome = {
  claimed: boolean;
  delivery: {
    id: string;
    deliveryId: string;
    messageId: string;
    channelId: string | null;
    status: "pending" | "sent" | "failed" | "retrying";
    scheduledAt: Date;
    createdAt: Date;
    sentAt: Date | null;
    error: string | null;
  };
};

/** Recording stubs plus the outcome of every call. */
function harness(
  overrides: {
    claim?: () => Promise<ClaimOutcome>;
    token?: string | null;
    send?: () => Promise<void>;
  } = {},
) {
  const calls: string[] = [];
  const sent: unknown[] = [];
  const marked: string[] = [];

  const deliveries = {
    claim: async (data: {
      deliveryId: string;
      messageId: string;
      channelId: string | null;
      scheduledAt: Date;
    }) => {
      calls.push(`claim:${data.deliveryId}`);
      if (overrides.claim) return overrides.claim();
      return {
        claimed: true,
        delivery: {
          id: "1",
          deliveryId: data.deliveryId,
          messageId: data.messageId,
          channelId: data.channelId,
          status: "pending" as const,
          scheduledAt: data.scheduledAt,
          createdAt: new Date("2026-12-04T19:00:00.000Z"),
          sentAt: null,
          error: null,
        },
      };
    },
    markSent: async (deliveryId: string, sentAt: Date) => {
      marked.push(`sent:${deliveryId}:${sentAt.toISOString()}`);
    },
    markFailed: async (deliveryId: string, error: string) => {
      marked.push(`failed:${deliveryId}:${error}`);
    },
  };

  const bots = {
    getBot: async (botId: string) => {
      calls.push(`getBot:${botId}`);
      return {
        id: botId,
        token: overrides.token === undefined ? "tok" : overrides.token,
        enabled: true,
        hookEnabled: true,
      };
    },
  };

  const messages = {
    setLastSent: async (messageId: string) => {
      calls.push(`setLastSent:${messageId}`);
    },
  };

  const telegram = {
    sendMessage: async (token: string, chatId: string, text: string) => {
      calls.push(`send:${token}:${chatId}`);
      sent.push(text);
      if (overrides.send) return overrides.send();
    },
  };

  const metrics = {
    messageDelivery: (result: string) => calls.push(`metric:${result}`),
    observeMessageDeliveryDuration: () => undefined,
  };

  const config = { capabilities: { messageDelivery: true } };

  const service = new MessageDeliveryService(
    deliveries as never,
    bots as never,
    messages as never,
    telegram as never,
    metrics as never,
    config as never,
  );

  return { service, calls, sent, marked };
}

test("a new delivery is sent once and recorded", async () => {
  const { service, calls, sent, marked } = harness();

  const result = await service.deliver(request());

  assert.equal(result.success, true);
  assert.equal(result.status, "sent");
  assert.equal(result.deliveryId, DELIVERY_ID);
  assert.deepEqual(sent, ["Hello"]);
  assert.deepEqual(calls, [
    `claim:${DELIVERY_ID}`,
    `getBot:${BOT_ID}`,
    `send:tok:42`,
    `setLastSent:${MESSAGE_ID}`,
    "metric:sent",
  ]);
  assert.equal(marked[0].startsWith(`sent:${DELIVERY_ID}:`), true);
});

test("a forced retry is a duplicate and does not send again", async () => {
  // The idempotency criterion: the back-end retries the same tick after a lost
  // response, and the second attempt must not reach Telegram.
  const { service, sent, marked } = harness({
    claim: async () => ({
      claimed: false,
      delivery: {
        id: "1",
        deliveryId: DELIVERY_ID,
        messageId: MESSAGE_ID,
        channelId: "42",
        status: "sent" as const,
        scheduledAt: new Date("2026-12-04T19:00:00.000Z"),
        createdAt: new Date("2026-12-04T19:00:00.000Z"),
        sentAt: new Date("2026-12-04T19:00:01.000Z"),
        error: null,
      },
    }),
  });

  const result = await service.deliver(request());

  assert.equal(result.status, "duplicate");
  assert.equal(result.success, true);
  // The original send time, which is what the back-end stamps.
  assert.equal(result.lastSentTime, "2026-12-04T19:00:01.000Z");
  assert.deepEqual(sent, []);
  assert.deepEqual(marked, []);
});

test("a duplicate with no sent_at falls back to the claim time", async () => {
  const { service } = harness({
    claim: async () => ({
      claimed: false,
      delivery: {
        id: "1",
        deliveryId: DELIVERY_ID,
        messageId: MESSAGE_ID,
        channelId: "42",
        status: "pending" as const,
        scheduledAt: new Date("2026-12-04T19:00:00.000Z"),
        createdAt: new Date("2026-12-04T18:59:59.000Z"),
        sentAt: null,
        error: null,
      },
    }),
  });

  const result = await service.deliver(request());

  assert.equal(result.lastSentTime, "2026-12-04T18:59:59.000Z");
});

test("an upstream failure is reported and the row is marked failed", async () => {
  const { service, marked } = harness({
    send: async () => {
      throw new TelegramSendError(502, "Telegram returned 502");
    },
  });

  await assert.rejects(service.deliver(request()), TelegramDeliveryError);

  assert.equal(marked[0].startsWith(`failed:${DELIVERY_ID}:`), true);
});

test("a bot without a token fails without sending", async () => {
  const { service, sent, marked } = harness({ token: null });

  await assert.rejects(service.deliver(request()), /no token/);

  assert.deepEqual(sent, []);
  assert.equal(marked[0].startsWith(`failed:${DELIVERY_ID}:`), true);
});

test("no message id skips the last_sent stamp", async () => {
  const { service, calls } = harness();

  await service.deliver(request({ messageId: undefined }));

  assert.equal(
    calls.some((call) => call.startsWith("setLastSent")),
    false,
  );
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
    await new TelegramSender().sendMessage("tok", "42", "**bold**");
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

test("a non-2xx Telegram response raises with its status", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("nope", { status: 400 })) as typeof fetch;

  try {
    await assert.rejects(
      new TelegramSender().sendMessage("tok", "42", "x"),
      (error: unknown) =>
        error instanceof TelegramSendError && error.status === 400,
    );
  } finally {
    globalThis.fetch = original;
  }
});
