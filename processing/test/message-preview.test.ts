import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessagePreviewRequestDto } from "../src/http/message-preview.dto.js";
import { MessagePreviewService } from "../src/http/message-preview.service.js";
import { MessageRenderService } from "../src/messages/delivery/message-render.service.js";

/**
 * Preview behaviour.
 *
 * The legacy route was request-driven, so the port must not send, queue or
 * persist anything: `id` is read only to recover `last_sent_time`. These cases
 * assert that, plus the render-failure paths the admin UI depends on.
 */

const STATION_ID = "507f1f77bcf86cd799439011";
const MESSAGE_ID = "507f1f77bcf86cd799439099";

function stationRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: STATION_ID,
    stationId: 1,
    stationName: "Test",
    stationAlias: null,
    gridInterconnectionType: "grid",
    connectionStatus: "connected",
    batteryCapacity: 10,
    dischargeTargetSoc: null,
    chargeTargetSoc: null,
    enabled: true,
    order: 1,
    ...overrides,
  };
}

/**
 * Builds the service over recording stubs.
 *
 * `calls` records every repository read, which is how the "nothing is
 * persisted" cases are asserted: a write would have to appear there.
 */
function harness(
  overrides: {
    message?: Record<string, unknown> | null;
    stations?: Record<string, unknown>[];
    stationData?: Record<string, unknown> | null;
  } = {},
) {
  const calls: string[] = [];

  const messages = {
    getMessage: async (id: string) => {
      calls.push(`getMessage:${id}`);
      return overrides.message ?? null;
    },
  };

  const stationsData = {
    getStationDataTuple: async (stationId: number) => {
      calls.push(`getStationDataTuple:${stationId}`);
      return overrides.stationData === undefined
        ? { current: { station_id: 1, battery_soc: 50 }, previous: null }
        : overrides.stationData;
    },
    getAverageColumn: async () => 0,
    getLastStationData: async () => null,
    getAssumedConnectionStatus: async () => "NORMAL" as const,
    getLastExtDataByUserIds: async () => new Map(),
  };

  const dashboard = {
    getStationsByIds: async () =>
      new Map(
        (overrides.stations ?? [stationRecord()]).map((record) => [
          record.id as string,
          record,
        ]),
      ),
    getStationById: async () => stationRecord(),
    getBuildingByStationId: async () => null,
  };

  const settings = {
    getInt: async (_key: string, fallback: number) => fallback,
    getNumber: async (_key: string, fallback: number) => fallback,
  };

  const config = {
    deyeReportIntervalSeconds: 300,
    deyeAssumedOfflineReports: 2,
    botTimezone: "utc",
  };

  // The preview route delegates rendering to the shared render service, which
  // the delivery job uses too.
  const render = new MessageRenderService(
    messages as never,
    stationsData as never,
    dashboard as never,
    settings as never,
    config as never,
  );

  const service = new MessagePreviewService(render);

  return { service, calls };
}

function request(
  overrides: Partial<MessagePreviewRequestDto> = {},
): MessagePreviewRequestDto {
  return {
    name: "Test",
    messageTemplate: "return 'Hello';",
    timeoutTemplate: "return 300;",
    shouldSendTemplate: "return true;",
    templateMacros: undefined,
    stations: [STATION_ID],
    language: "en",
    ...overrides,
  };
}

test("a preview renders message, shouldSend, timeout and nextSendTime", async () => {
  const { service } = harness();

  const result = await service.preview(request());

  assert.equal(result.success, true);
  assert.equal(result.message, "Hello");
  assert.equal(result.shouldSend, true);
  assert.equal(result.timeout, 300);
  assert.ok(!Number.isNaN(Date.parse(result.nextSendTime)));
});

test("a preview only reads", async () => {
  const { service, calls } = harness();

  await service.preview(request());

  // The only repository read is the station measurement lookup.
  assert.deepEqual(calls, ["getStationDataTuple:1"]);
});

test("a draft preview does not read a message", async () => {
  const { service, calls } = harness();

  await service.preview(request({ id: undefined }));

  assert.equal(
    calls.some((call) => call.startsWith("getMessage")),
    false,
  );
});

test("an existing id is read for last_sent_time", async () => {
  const { service, calls } = harness({
    message: { lastSentTime: new Date("2026-01-01T00:00:00Z") },
  });

  await service.preview(request({ id: MESSAGE_ID }));

  assert.deepEqual(calls, [
    `getMessage:${MESSAGE_ID}`,
    "getStationDataTuple:1",
  ]);
});

test("a render failure surfaces the message template error", async () => {
  const { service } = harness();

  await assert.rejects(
    service.preview(request({ messageTemplate: "return data.missing.attr;" })),
    /Error in 'Message' template/,
  );
});

test("a timeout failure surfaces the timeout template error", async () => {
  const { service } = harness();

  await assert.rejects(
    service.preview(request({ timeoutTemplate: "return 'abc';" })),
    /Error in 'Send timeout' template/,
  );
});

test("a should-send failure surfaces the should-send template error", async () => {
  const { service } = harness();

  await assert.rejects(
    service.preview(
      request({ shouldSendTemplate: "return data.missing.attr;" }),
    ),
    /Error in 'Should send' template/,
  );
});

test("an unknown station id renders an empty station list", async () => {
  const { service } = harness({ stations: [] });

  // The legacy lookup dropped unknown ids rather than rejecting, so the
  // message renders with no stations.
  const result = await service.preview(request());

  assert.equal(result.success, true);
  assert.deepEqual((result.data as Record<string, unknown>).stations, []);
});

test("the collected data is reported", async () => {
  const { service } = harness();

  const result = await service.preview(request());

  assert.notEqual(result.data, null);
  assert.ok(Array.isArray((result.data as Record<string, unknown>).stations));
});
