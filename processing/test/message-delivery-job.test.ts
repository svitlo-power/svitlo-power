import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageDeliveryJob } from "../src/messages/delivery/message-delivery.job.js";
import { computeDeliveryId } from "../src/messages/delivery/delivery-id.js";
import type { MessageRecord } from "../src/database/repositories/messages.repository.js";
import type {
  DeliverInput,
  DeliverOutcome,
} from "../src/messages/delivery/delivery-types.js";

/**
 * The Processor's delivery tick.
 *
 * The back-end tick renders `migrated=false`; this one renders the
 * `migrated=true` set itself. Without it those messages are delivered by
 * nobody, which is the gap #227's target flow assumes is closed.
 */

const MESSAGE_ID = "507f1f77bcf86cd799439099";
const BOT_ID = "507f1f77bcf86cd799439001";
const TICK = new Date("2026-12-04T19:00:00.000Z");

function messageRecord(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: MESSAGE_ID,
    channelId: "42",
    name: "Test",
    messageTemplate: "return 'Hello';",
    shouldSendTemplate: "return true;",
    timeoutTemplate: "return 300;",
    templateMacros: null,
    botId: BOT_ID,
    lastSentTime: null,
    enabled: true,
    language: "en",
    stationIds: [],
    migrated: true,
    ...overrides,
  };
}

function harness(
  overrides: {
    records?: MessageRecord[];
    item?: {
      message: string;
      shouldSend: boolean;
      timeout: number;
      nextSendTime: Date;
      data: null;
    } | null;
    holder?: boolean;
    acquire?: () => Promise<boolean>;
    deliver?: (input: DeliverInput) => Promise<DeliverOutcome>;
    capability?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const delivered: DeliverInput[] = [];

  const config = {
    capabilities: {
      messageDelivery:
        overrides.capability === undefined ? true : overrides.capability,
    },
  };

  const leaseCalls: string[] = [];

  const lease = {
    isHolder: overrides.holder === undefined ? true : overrides.holder,
    acquire: async () => {
      leaseCalls.push("acquire");
      return overrides.acquire ? overrides.acquire() : true;
    },
    start: () => leaseCalls.push("start"),
    stopRenewing: () => leaseCalls.push("stopRenewing"),
  };

  const messages = {
    getMessages: async (all: boolean, migrated?: boolean) => {
      calls.push(`getMessages:${all}:${migrated}`);
      return overrides.records ?? [messageRecord()];
    },
  };

  const render = {
    renderStored: async (record: MessageRecord) => {
      calls.push(`render:${record.id}`);
      return overrides.item === undefined
        ? {
            message: "Hello",
            shouldSend: true,
            timeout: 300,
            nextSendTime: TICK,
            data: null,
          }
        : overrides.item;
    },
  };

  const delivery = {
    deliver: async (input: DeliverInput): Promise<DeliverOutcome> => {
      delivered.push(input);
      calls.push(`deliver:${input.deliveryId}`);
      if (overrides.deliver) return overrides.deliver(input);
      return {
        success: true,
        deliveryId: input.deliveryId,
        status: "sent" as const,
        lastSentTime: TICK.toISOString(),
      };
    },
  };

  const job = new MessageDeliveryJob(
    config as never,
    lease as never,
    messages as never,
    render as never,
    delivery as never,
  );

  return { job, calls, delivered, leaseCalls };
}

test("the tick delivers the messages the Processor owns", async () => {
  const { job, calls, delivered } = harness();

  const result = await job.run();

  // `migrated=true` is the Processor's half of the partition.
  assert.deepEqual(calls[0], "getMessages:false:true");
  assert.equal(result.considered, 1);
  assert.equal(result.sent, 1);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].messageId, MESSAGE_ID);
  assert.equal(delivered[0].botId, BOT_ID);
  assert.equal(delivered[0].content, "Hello");
  assert.equal(
    delivered[0].deliveryId,
    computeDeliveryId(MESSAGE_ID, "42", TICK),
  );
});

test("the tick is skipped while the flag is off", async () => {
  // The back-end owns delivery in that state; both senders must not run.
  const { job, calls } = harness({ capability: false });

  const result = await job.run();

  assert.equal(result.skipped, true);
  assert.deepEqual(calls, []);
});

test("a standby replica does not deliver", async () => {
  const { job, calls } = harness({ holder: false, acquire: async () => false });

  const result = await job.run();

  assert.equal(result.skipped, true);
  assert.equal(
    calls.some((call) => call.startsWith("deliver")),
    false,
  );
});

test("a replica that can acquire the lease delivers", async () => {
  const { job, delivered } = harness({
    holder: false,
    acquire: async () => true,
  });

  const result = await job.run();

  assert.equal(result.skipped, false);
  assert.equal(delivered.length, 1);
});

test("the tick renews its lease and stops renewing when it ends", async () => {
  // The lease TTL is shorter than a slow tick, so it has to be renewed while
  // the tick runs — and not kept alive afterwards by an idle instance.
  const { job, leaseCalls } = harness();

  await job.run();

  assert.deepEqual(leaseCalls, ["start", "stopRenewing"]);
});

test("a skipped tick does not renew a lease it never held", async () => {
  const { job, leaseCalls } = harness({ capability: false });

  await job.run();

  assert.deepEqual(leaseCalls, []);
});

test("a message that is not due yet waits", async () => {
  const future = new Date(Date.now() + 60_000);
  const { job, delivered } = harness({
    item: {
      message: "Hello",
      shouldSend: true,
      timeout: 300,
      nextSendTime: future,
      data: null,
    },
  });

  await job.run();

  assert.deepEqual(delivered, []);
});

test("a message whose should-send is false is not delivered", async () => {
  const { job, delivered } = harness({
    item: {
      message: "Hello",
      shouldSend: false,
      timeout: 300,
      nextSendTime: TICK,
      data: null,
    },
  });

  await job.run();

  assert.deepEqual(delivered, []);
});

test("a message with no renderable station is skipped", async () => {
  const { job, delivered } = harness({ item: null });

  const result = await job.run();

  assert.equal(result.considered, 1);
  assert.deepEqual(delivered, []);
});

test("a message without a bot is skipped, not failed", async () => {
  const { job, delivered } = harness({
    records: [messageRecord({ botId: null })],
  });

  const result = await job.run();

  assert.deepEqual(delivered, []);
  assert.equal(result.failed, 0);
});

test("one failed message does not block the rest of the tick", async () => {
  const second = messageRecord();
  second.id = "507f1f77bcf86cd799439098";
  const { job, delivered } = harness({
    records: [messageRecord(), second],
    deliver: async (input: DeliverInput) => {
      if (input.messageId === MESSAGE_ID) throw new Error("telegram 502");
      return {
        success: true,
        deliveryId: "x",
        status: "sent" as const,
        lastSentTime: TICK.toISOString(),
      };
    },
  });

  const result = await job.run();

  assert.equal(result.failed, 1);
  assert.equal(result.sent, 1);
  assert.equal(delivered.length, 2);
});

test("a duplicate is counted as a duplicate, not a send", async () => {
  const { job } = harness({
    deliver: async () => ({
      success: true,
      deliveryId: "x",
      status: "duplicate" as const,
      lastSentTime: TICK.toISOString(),
    }),
  });

  const result = await job.run();

  assert.equal(result.duplicates, 1);
  assert.equal(result.sent, 0);
});

test("the schedule fires repeatedly on the interval", async () => {
  const { job } = harness();
  let ticks = 0;

  const timer = job.schedule(20, async () => {
    ticks += 1;
    return null;
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 70));
  } finally {
    clearInterval(timer);
  }

  assert.ok(ticks >= 2, `expected at least 2 ticks, got ${ticks}`);
});
