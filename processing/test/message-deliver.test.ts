import assert from "node:assert/strict";
import { test } from "node:test";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import {
  MessageDeliverRequestDto,
  type MessageDeliverRequestDto as MessageDeliverRequestDtoType,
} from "../src/http/message-deliver.dto.js";
import {
  MessageDeliveryService,
  TelegramDeliveryError,
} from "../src/messages/delivery/message-delivery.service.js";
import { TelegramSendError } from "../src/messages/delivery/telegram-sender.js";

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
  overrides: Partial<MessageDeliverRequestDtoType> = {},
): MessageDeliverRequestDtoType {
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
    attempts: number;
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
          attempts: 0,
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

  // The service resolves a sender by channel, so the stub stands in for the
  // registry rather than for Telegram itself.
  const telegram = {
    channel: "telegram" as const,
    send: async (
      target: { botToken: string; chatId: string },
      text: string,
    ) => {
      calls.push(`send:${target.botToken}:${target.chatId}`);
      sent.push(text);
      if (overrides.send) return overrides.send();
    },
  };

  const senders = {
    senderFor: () => telegram,
  };

  const metrics = {
    messageDelivery: (result: string) => calls.push(`metric:${result}`),
    observeMessageDeliveryDuration: () => undefined,
  };

  const service = new MessageDeliveryService(
    deliveries as never,
    bots as never,
    messages as never,
    senders as never,
    metrics as never,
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
        attempts: 0,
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

test("a duplicate whose row is still pending does not backdate last_sent", async () => {
  // The row exists but nothing has been sent: reporting the claim time as
  // `lastSentTime` would make the back-end stamp a `last_sent_time` for a
  // message that never went out, shifting the next tick earlier.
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
        attempts: 0,
      },
    }),
  });

  const before = Date.now();
  const result = await service.deliver(request());

  assert.equal(result.status, "duplicate");
  // The caller's own clock, not the claim time.
  assert.ok(Date.parse(result.lastSentTime) >= before - 1000);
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

test("a failed row is retried by the next claim", async () => {
  // The claim is what makes a retry safe: a `failed` row is re-opened rather
  // than treated as an already-sent duplicate, so a transient channel outage
  // cannot silently drop a message.
  const { service, sent } = harness({
    claim: async () => ({
      claimed: true,
      delivery: {
        id: "1",
        deliveryId: DELIVERY_ID,
        messageId: MESSAGE_ID,
        channelId: "42",
        status: "pending" as const,
        scheduledAt: new Date("2026-12-04T19:00:00.000Z"),
        createdAt: new Date("2026-12-04T19:00:00.000Z"),
        sentAt: null,
        error: null,
        attempts: 1,
      },
    }),
  });

  const result = await service.deliver(request());

  assert.equal(result.status, "sent");
  assert.deepEqual(sent, ["Hello"]);
});

test("an unparseable scheduledAt is refused before it claims an id", async () => {
  const { service, calls } = harness();

  await assert.rejects(
    service.deliver(request({ scheduledAt: "not-a-date" })),
    /not a valid date/,
  );

  // Nothing was claimed, so no row with an invalid `scheduled_at` exists.
  assert.deepEqual(calls, []);
});

test("a bot without a token fails without sending", async () => {
  const { service, sent, marked } = harness({ token: null });

  await assert.rejects(service.deliver(request()), TelegramDeliveryError);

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
 * The wire shape.
 *
 * `deliveryId` is the dedup key, so an arbitrary caller-chosen value must not
 * be able to claim a slot in the ledger, and `scheduledAt` is persisted — an
 * unparseable value would write an invalid `scheduled_at` row.
 */
test("the request accepts the shape both implementations produce", async () => {
  const errors = await validate(
    plainToInstance(MessageDeliverRequestDto, request()),
  );

  assert.deepEqual(errors, []);
});

test("a deliveryId that is not a 16-char hex prefix is rejected", async () => {
  for (const deliveryId of [
    "",
    "short",
    "0123456789abcde",
    "0123456789abcdef0",
    "zzzzzzzzzzzzzzzz",
  ]) {
    const errors = await validate(
      plainToInstance(MessageDeliverRequestDto, request({ deliveryId })),
    );
    assert.ok(
      errors.some((error) => error.property === "deliveryId"),
      `expected ${JSON.stringify(deliveryId)} to be rejected`,
    );
  }
});

test("an unparseable scheduledAt is rejected", async () => {
  const errors = await validate(
    plainToInstance(
      MessageDeliverRequestDto,
      request({ scheduledAt: "not-a-date" }),
    ),
  );

  assert.ok(errors.some((error) => error.property === "scheduledAt"));
});
