import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MessageGeneratorService,
  type GeneratorMessage,
  type GeneratorStation,
  type GeneratorTemplating,
} from "../src/messages/generator/service.js";
import type { RequestResolverContext } from "../src/messages/generator/context.js";

/**
 * Port of `back-end/tests/app/services/message_generator/test_service.py`.
 *
 * The Python cases mocked the generator's repositories and asserted on the
 * rendered `MessageItem`; the same cases are restated against the ported
 * service, with the templating layer stubbed so each case exercises the
 * generator's own Collect/Resolve flow rather than QuickJS.
 */

const STATION_ID = "507f1f77bcf86cd799439011";

/** A station with measurement data, as `get_station_data_tuple` returns it. */
const MEASURED = {
  current: { station_id: 1, battery_soc: 42 },
  previous: { station_id: 1, battery_soc: 40 },
};

function station(overrides: Partial<GeneratorStation> = {}): GeneratorStation {
  return {
    id: STATION_ID,
    stationId: 1,
    stationName: "Test",
    stationAlias: null,
    gridInterconnectionType: "grid",
    connectionStatus: "connected",
    batteryCapacity: 10,
    enabled: true,
    order: 1,
    ...overrides,
  };
}

function message(overrides: Partial<GeneratorMessage> = {}): GeneratorMessage {
  return {
    name: "Test",
    messageTemplate: "return 'Hello';",
    shouldSendTemplate: "return true;",
    timeoutTemplate: "return 300;",
    templateMacros: null,
    stations: [station()],
    lastSentTime: null,
    language: "en",
    ...overrides,
  };
}

/**
 * Templating stub.
 *
 * The generator calls each template several times (Collect then Resolve), so
 * the stub *executes* the body's request calls against the data instead of
 * returning a constant: that is what makes the two-pass flow observable, and
 * it mirrors what the sandbox does for real.
 */
function templating(
  overrides: Partial<GeneratorTemplating> = {},
): GeneratorTemplating {
  return {
    generateMessage: async (template, data) => {
      if (template === "raise") throw new Error("boom");
      invokeRequests(data);
      return "Hello";
    },
    getSendTimeout: async (_template, data) => {
      invokeRequests(data);
      return 300;
    },
    getShouldSend: async (template, data) => {
      if (template !== null && template !== undefined) invokeRequests(data);
      return true;
    },
    ...overrides,
  };
}

/**
 * Calls the request methods the data carries, so the Collect pass records them.
 *
 * Every bound method is fired: the stub is not parsing the template, and the
 * cases assert on which requests were collected rather than on which the
 * template textually mentions.
 */
function invokeRequests(data: Record<string, unknown>): void {
  const targets: Record<string, unknown>[] = [];
  if (data.station) targets.push(data.station as Record<string, unknown>);
  for (const entry of (data.stations ?? []) as Record<string, unknown>[]) {
    targets.push(entry);
  }

  for (const target of targets) {
    for (const [name, value] of Object.entries(target)) {
      if (typeof value !== "function") continue;
      const args = ARGUMENTS[name] ?? [];
      (value as (...args: unknown[]) => unknown)(...args);
    }
  }
}

/** Placeholder arguments per request method, keyed by method name. */
const ARGUMENTS: Record<string, unknown[]> = {
  get_average: ["consumption_power", new Date()],
  get_average_all: ["generation_power", new Date()],
  get_average_minutes: ["battery_power", 30],
  get_assumed_state: [],
  get_estimate_discharge_time: [],
  get_ext_grid_state: [],
};

/**
 * Fires only the request methods the template textually mentions.
 *
 * The default stub fires everything, which is right for the cases that assert
 * on the collected set; this variant is for the case that needs the control and
 * content passes to collect different sets.
 */
function invokeMentioned(
  template: string,
  data: Record<string, unknown>,
): void {
  const targets: Record<string, unknown>[] = [];
  if (data.station) targets.push(data.station as Record<string, unknown>);
  for (const entry of (data.stations ?? []) as Record<string, unknown>[]) {
    targets.push(entry);
  }

  for (const target of targets) {
    for (const [name, value] of Object.entries(target)) {
      if (typeof value !== "function") continue;
      if (!template.includes(name)) continue;
      const args = ARGUMENTS[name] ?? [];
      (value as (...args: unknown[]) => unknown)(...args);
    }
  }
}

function dependencies(
  overrides: Partial<{
    getStationDataTuple: (
      stationId: number,
      timeZone: string,
    ) => Promise<Record<string, unknown> | null>;
    resolve: RequestResolverContext;
  }> = {},
) {
  return {
    getStationDataTuple: async () => null,
    resolve: {
      reportIntervalSeconds: 300,
      assumedOfflineReports: 2,
      stationsData: {
        getAverageColumn: async () => 0,
        getLastStationData: async () => null,
        getAssumedConnectionStatus: async () => "NORMAL",
      },
      stations: { getStation: async () => null },
      extData: { getLastExtDataByUserIds: async () => new Map() },
      buildings: { getBuildingByStationId: async () => null },
      settings: {
        getInt: async (_key, fallback) => fallback,
        getNumber: async (_key, fallback) => fallback,
      },
    } satisfies RequestResolverContext,
    ...overrides,
  };
}

test("all stations disabled yields no message", async () => {
  const service = new MessageGeneratorService(
    templating(),
    dependencies(),
    "utc",
  );
  const result = await service.generateMessage(
    message({ stations: [station({ enabled: false })] }),
  );
  assert.equal(result, null);
});

test("a single disabled station yields no message", async () => {
  const service = new MessageGeneratorService(
    templating(),
    dependencies(),
    "utc",
  );
  const result = await service.generateMessage(
    message({ stations: [station({ enabled: false })] }),
  );
  assert.equal(result, null);
});

test("forcing renders a disabled station", async () => {
  const service = new MessageGeneratorService(
    templating(),
    dependencies(),
    "utc",
  );
  const result = await service.generateMessage(
    message({ stations: [station({ enabled: false })] }),
    true,
  );
  assert.notEqual(result, null);
  assert.equal(result?.message, "Hello");
});

/**
 * `get_estimate_discharge_time` and `get_ext_grid_state` take the station
 * *document* id, which `_add_methods` reads off the station entry's `id`. The
 * Python `to_dict()` supplied it; the port has to set it explicitly, or the
 * request is bound to `""` and the estimate silently returns "00:00".
 */
test("the station entry carries its document id for the estimate request", async () => {
  let seen: Record<string, unknown> | null = null;
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen = data.station as Record<string, unknown>;
        return "Hello";
      },
    }),
    dependencies({ getStationDataTuple: async () => MEASURED }),
    "utc",
  );

  await service.generateMessage(message());

  assert.equal((seen as Record<string, unknown> | null)?.id, STATION_ID);
});

/**
 * A station entry without a document id is a wiring bug, not a data
 * condition: binding the estimate to `""` would resolve against nothing and
 * return "00:00", which is indistinguishable from a real answer. The
 * generator sets `id` from the station it was asked to render, so this
 * asserts the entry the template receives is never missing it.
 */
test("a station entry always carries a document id", async () => {
  let seen: Record<string, unknown> | null = null;
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen = data.station as Record<string, unknown>;
        return "Hello";
      },
    }),
    // A measurement with no `id` of its own: the entry's id comes from the
    // station, not from the measurement.
    dependencies({
      getStationDataTuple: async () => ({
        current: { station_id: 1, battery_soc: 42 },
        previous: null,
      }),
    }),
    "utc",
  );

  await service.generateMessage(message());

  assert.equal((seen as Record<string, unknown> | null)?.id, STATION_ID);
});

test("a render returns message, shouldSend and timeout", async () => {
  const service = new MessageGeneratorService(
    templating(),
    dependencies(),
    "utc",
  );
  const result = await service.generateMessage(message());

  assert.notEqual(result, null);
  assert.equal(result?.message, "Hello");
  assert.equal(result?.shouldSend, true);
  assert.equal(result?.timeout, 300);
});

test("data is null unless the caller asks for it", async () => {
  const service = new MessageGeneratorService(
    templating(),
    dependencies(),
    "utc",
  );
  assert.equal((await service.generateMessage(message()))?.data, null);
});

test("include_data reports the stations and the requests", async () => {
  const service = new MessageGeneratorService(
    templating(),
    dependencies({ getStationDataTuple: async () => MEASURED }),
    "utc",
  );

  const result = await service.generateMessage(
    message({
      messageTemplate:
        "return `${data.station.get_average('consumption_power')}`;",
    }),
    false,
    true,
  );

  assert.notEqual(result?.data, null);
  const data = result?.data as Record<string, unknown>;
  assert.ok(Array.isArray(data.stations));
  assert.ok(Array.isArray(data.requests));
  // The request the body made is reported with its canonical description.
  const requests = data.requests as { request: string; value: unknown }[];
  assert.ok(
    requests.some((entry) => entry.request.startsWith("get_average(")),
    `unexpected requests: ${JSON.stringify(requests)}`,
  );
});

test("the station alias is used for the localized name", async () => {
  const seen: Record<string, unknown>[] = [];
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen.push(data.station as Record<string, unknown>);
        return "Hello";
      },
    }),
    dependencies({ getStationDataTuple: async () => MEASURED }),
    "utc",
  );

  await service.generateMessage(
    message({
      language: "uk",
      stations: [
        station({ stationName: "Test", stationAlias: { uk: "Тест" } }),
      ],
    }),
  );

  assert.equal(seen[0]?.name, "Тест");
});

test("the station name is used when there is no alias", async () => {
  const seen: Record<string, unknown>[] = [];
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen.push(data.station as Record<string, unknown>);
        return "Hello";
      },
    }),
    dependencies({ getStationDataTuple: async () => MEASURED }),
    "utc",
  );

  await service.generateMessage(message({ language: "en" }));

  assert.equal(seen[0]?.name, "Test");
});

test("station data is merged into the station entry", async () => {
  const seen: Record<string, unknown>[] = [];
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen.push(data.station as Record<string, unknown>);
        return "Hello";
      },
    }),
    dependencies({ getStationDataTuple: async () => MEASURED }),
    "utc",
  );

  await service.generateMessage(message());

  assert.deepEqual(seen[0]?.current, MEASURED.current);
  assert.deepEqual(seen[0]?.previous, MEASURED.previous);
  assert.equal(seen[0]?.battery_capacity, 10);
});

test("a single station is also exposed as data.station", async () => {
  const seen: Record<string, unknown>[] = [];
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen.push(data as unknown as Record<string, unknown>);
        return "Hello";
      },
    }),
    dependencies({ getStationDataTuple: async () => MEASURED }),
    "utc",
  );

  await service.generateMessage(message());

  assert.equal(seen[0]?.station, (seen[0]?.stations as unknown[])[0]);
});

test("stations are ordered by their order field", async () => {
  const seen: Record<string, unknown>[][] = [];
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen.push(data.stations as unknown as Record<string, unknown>[]);
        return "Hello";
      },
    }),
    dependencies({ getStationDataTuple: async () => MEASURED }),
    "utc",
  );

  await service.generateMessage(
    message({
      stations: [
        station({ id: "b", stationName: "Second", order: 2 }),
        station({ id: "a", stationName: "First", order: 1 }),
      ],
    }),
  );

  assert.deepEqual(
    (seen[0] ?? []).map((entry) => entry.name),
    ["First", "Second"],
  );
});

test("a station without measurements gets no request methods", async () => {
  const seen: Record<string, unknown>[] = [];
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen.push(data.station as Record<string, unknown>);
        return "Hello";
      },
    }),
    dependencies({ getStationDataTuple: async () => null }),
    "utc",
  );

  await service.generateMessage(message());

  assert.equal(seen[0]?.get_average, undefined);
  assert.equal(seen[0]?.get_ext_grid_state, undefined);
});

test("last_sent_time is exposed in the message timezone", async () => {
  const seen: string[] = [];
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (_template, data) => {
        seen.push(String(data.last_sent_time));
        return "Hello";
      },
    }),
    dependencies(),
    "Europe/Kyiv",
  );

  const lastSent = new Date("2026-01-01T12:00:00Z");
  await service.generateMessage(message({ lastSentTime: lastSent }));

  // Kyiv is UTC+02:00 in January, so the value is rendered with that offset.
  assert.equal(seen[0], "2026-01-01T14:00:00.000+02:00");
});

test("the timeout is exposed to the body", async () => {
  const seen: unknown[] = [];
  const service = new MessageGeneratorService(
    templating({
      getSendTimeout: async () => 450,
      generateMessage: async (_template, data) => {
        seen.push(data.timeout);
        return "Hello";
      },
    }),
    dependencies(),
    "utc",
  );

  const result = await service.generateMessage(message());

  assert.equal(seen[0], 450);
  assert.equal(result?.timeout, 450);
});

test("next_send_time is last_sent_time plus the timeout", async () => {
  const service = new MessageGeneratorService(
    templating(),
    dependencies(),
    "utc",
  );
  const lastSent = new Date(Date.now() - 60_000);

  const result = await service.generateMessage(
    message({ lastSentTime: lastSent }),
  );

  // 300s timeout, 60s already elapsed, so the next send is 240s from now.
  const expected = lastSent.getTime() + 300_000;
  assert.equal(result?.nextSendTime.getTime(), expected);
});

test("a next_send_time in the past becomes now", async () => {
  const service = new MessageGeneratorService(
    templating(),
    dependencies(),
    "utc",
  );
  const before = Date.now();

  const result = await service.generateMessage(
    message({ lastSentTime: new Date(before - 3_600_000) }),
  );

  assert.ok((result?.nextSendTime.getTime() ?? 0) >= before);
});

test("a request made only by the body is resolved once", async () => {
  // The control templates are plain `return true;` / `return 300;`, so a stub
  // that fires only the methods the template mentions collects the request for
  // the content pass alone: one resolution.
  const resolved: string[] = [];
  // Measurement data is required: a station without a `current` entry gets no
  // request methods at all.
  const deps = dependencies({ getStationDataTuple: async () => MEASURED });
  deps.resolve = {
    ...deps.resolve,
    stationsData: {
      ...deps.resolve.stationsData,
      getAssumedConnectionStatus: async () => {
        resolved.push("assumed");
        return "NORMAL" as const;
      },
    },
  };

  const service = new MessageGeneratorService(
    templating({
      generateMessage: async (template, data) => {
        invokeMentioned(template, data);
        return "Hello";
      },
      getSendTimeout: async (template, data) => {
        invokeMentioned(template, data);
        return 300;
      },
      getShouldSend: async (template, data) => {
        if (template) invokeMentioned(template, data);
        return true;
      },
    }),
    deps,
    "utc",
  );

  await service.generateMessage(
    message({
      messageTemplate: "return `${data.station.get_assumed_state()}`;",
    }),
    false,
    true,
  );

  assert.equal(resolved.length, 1);
});

test("a request used by both passes is resolved once per pass", async () => {
  // The control template and the body both use the request, so each context
  // resolves it: two resolutions, matching the Python two-pass flow.
  const resolved: string[] = [];
  const deps = dependencies({ getStationDataTuple: async () => MEASURED });
  deps.resolve = {
    ...deps.resolve,
    stationsData: {
      ...deps.resolve.stationsData,
      getAssumedConnectionStatus: async () => {
        resolved.push("assumed");
        return "NORMAL" as const;
      },
    },
  };

  // The default stub fires every bound method, so both passes collect the
  // request and each resolves it.
  const service = new MessageGeneratorService(templating(), deps, "utc");

  await service.generateMessage(
    message({
      shouldSendTemplate:
        "return data.station.get_assumed_state() === 'NORMAL';",
      messageTemplate: "return data.station.get_assumed_state();",
    }),
    false,
    true,
  );

  assert.equal(resolved.length, 2);
});
test("a template render failure propagates", async () => {
  const service = new MessageGeneratorService(
    templating({
      generateMessage: async () => {
        throw new Error("boom");
      },
    }),
    dependencies(),
    "utc",
  );

  await assert.rejects(service.generateMessage(message()), /boom/);
});
