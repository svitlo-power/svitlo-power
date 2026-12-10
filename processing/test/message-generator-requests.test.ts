import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TemplateMethodMode,
  TemplateRequestContext,
  bindRequest,
  describeRequest,
  requestKey,
  type RequestResolverContext,
} from "../src/messages/generator/context.js";
import {
  AssumedStateRequest,
  AverageAllRequest,
  AverageMinutesRequest,
  AverageRequest,
  EstimateDischargeTimeRequest,
  GetExtGridStateRequest,
  REQUEST_PARAM_NAMES,
  createRequest,
} from "../src/messages/generator/requests.js";

/**
 * Port of `back-end/tests/app/services/message_generator/requests/`.
 *
 * The Python cases built an injector mock; here the resolver context is a plain
 * object, so each case only spells out the one dependency it exercises.
 */

const STATION_ID = "507f1f77bcf86cd799439011";

/** Resolver context with inert defaults. */
function makeContext(
  overrides: Partial<RequestResolverContext> = {},
): RequestResolverContext {
  return {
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
    ...overrides,
  };
}

test("AssumedStateRequest resolves the assumed status", async () => {
  const request = new AssumedStateRequest("1");
  assert.equal(await request.resolve(makeContext()), "NORMAL");
});

test("AssumedStateRequest stringifies as NORMAL", () => {
  assert.equal(String(new AssumedStateRequest("1")), "NORMAL");
});

test("AssumedStateRequest describes itself canonically", () => {
  const description = new AssumedStateRequest("1").describe();
  assert.match(description, /^get_assumed_state\(/);
  assert.match(description, /station_id=1/);
});

test("AverageRequest resolves the column average", async () => {
  const request = new AverageRequest(
    "1",
    "consumption_power",
    new Date("2026-01-01T00:00:00Z"),
  );
  const result = await request.resolve(
    makeContext({
      stationsData: {
        getAverageColumn: async () => 1500,
        getLastStationData: async () => null,
        getAssumedConnectionStatus: async () => "NORMAL",
      },
    }),
  );
  assert.equal(result, 1500);
});

test("AverageRequest describes itself canonically", () => {
  const request = new AverageRequest(
    "1",
    "consumption_power",
    new Date("2026-01-01T00:00:00Z"),
  );
  assert.match(request.describe(), /^get_average\(/);
});

test("AverageAllRequest resolves the column average", async () => {
  const request = new AverageAllRequest("1", "generation_power");
  const result = await request.resolve(
    makeContext({
      stationsData: {
        getAverageColumn: async () => 2000,
        getLastStationData: async () => null,
        getAssumedConnectionStatus: async () => "NORMAL",
      },
    }),
  );
  assert.equal(result, 2000);
});

test("AverageMinutesRequest averages over the requested window", async () => {
  const request = new AverageMinutesRequest("1", "battery_power", 30);
  const windows: { start: Date; end: Date }[] = [];
  const result = await request.resolve(
    makeContext({
      stationsData: {
        getAverageColumn: async (_id, _column, start, end) => {
          windows.push({ start: start as Date, end: end as Date });
          return 500;
        },
        getLastStationData: async () => null,
        getAssumedConnectionStatus: async () => "NORMAL",
      },
    }),
  );
  assert.equal(result, 500);
  assert.equal(windows.length, 1);
  const spanMinutes =
    (windows[0].end.getTime() - windows[0].start.getTime()) / 60_000;
  assert.equal(spanMinutes, 30);
});

test("EstimateDischargeTimeRequest resolves an HH:MM estimate", async () => {
  const request = new EstimateDischargeTimeRequest(STATION_ID);
  const result = await request.resolve(
    makeContext({
      stations: {
        getStation: async () => ({
          id: STATION_ID,
          batteryCapacity: 10,
          dischargeTargetSoc: null,
          chargeTargetSoc: null,
        }),
      },
      stationsData: {
        getAverageColumn: async () => 1000,
        getLastStationData: async () => ({ batterySoc: 100 }),
        getAssumedConnectionStatus: async () => "NORMAL",
      },
      settings: {
        getInt: async () => 30,
        getNumber: async (_key, fallback) => fallback,
      },
    }),
  );
  // 10 kWh * (100 - 10) / 100 = 7 kWh at 1 kW, which is 07:00. The target
  // SOC comes from the `discharge_target_soc` setting, which the stub leaves
  // at its default of 10 — the same default the Python helper uses.
  assert.equal(result, "07:00");
});

test("EstimateDischargeTimeRequest returns 00:00 without a station", async () => {
  const request = new EstimateDischargeTimeRequest("1");
  assert.equal(await request.resolve(makeContext()), "00:00");
});

test("EstimateDischargeTimeRequest returns 00:00 without battery capacity", async () => {
  const request = new EstimateDischargeTimeRequest(STATION_ID);
  const result = await request.resolve(
    makeContext({
      stations: {
        getStation: async () => ({
          id: STATION_ID,
          batteryCapacity: null,
          dischargeTargetSoc: null,
          chargeTargetSoc: null,
        }),
      },
    }),
  );
  assert.equal(result, "00:00");
});

test("EstimateDischargeTimeRequest returns 00:00 without station data", async () => {
  const request = new EstimateDischargeTimeRequest(STATION_ID);
  const result = await request.resolve(
    makeContext({
      stations: {
        getStation: async () => ({
          id: STATION_ID,
          batteryCapacity: 10,
          dischargeTargetSoc: null,
          chargeTargetSoc: null,
        }),
      },
    }),
  );
  assert.equal(result, "00:00");
});

test("EstimateDischargeTimeRequest returns 00:00 without a battery soc", async () => {
  const request = new EstimateDischargeTimeRequest(STATION_ID);
  const result = await request.resolve(
    makeContext({
      stations: {
        getStation: async () => ({
          id: STATION_ID,
          batteryCapacity: 10,
          dischargeTargetSoc: null,
          chargeTargetSoc: null,
        }),
      },
      stationsData: {
        getAverageColumn: async () => 0,
        getLastStationData: async () => ({ batterySoc: null }),
        getAssumedConnectionStatus: async () => "NORMAL",
      },
    }),
  );
  assert.equal(result, "00:00");
});

test("EstimateDischargeTimeRequest stringifies as 00:00", () => {
  assert.equal(String(new EstimateDischargeTimeRequest("1")), "00:00");
});

test("GetExtGridStateRequest resolves true when a reporter has grid state", async () => {
  const request = new GetExtGridStateRequest(STATION_ID);
  const result = await request.resolve(
    makeContext({
      buildings: {
        getBuildingByStationId: async () => ({ reportUserIds: ["user123"] }),
      },
      extData: {
        getLastExtDataByUserIds: async () =>
          new Map([["user123", { gridState: true }]]),
      },
    }),
  );
  assert.equal(result, true);
});

test("GetExtGridStateRequest resolves true when any reporter has grid state", async () => {
  const request = new GetExtGridStateRequest(STATION_ID);
  const seen: string[][] = [];
  const result = await request.resolve(
    makeContext({
      buildings: {
        getBuildingByStationId: async (stationId) => {
          // The request must look the building up by the station document
          // id it was bound with, not by an empty or external id.
          assert.equal(stationId, STATION_ID);
          return { reportUserIds: ["user-a", "user-b"] };
        },
      },
      extData: {
        getLastExtDataByUserIds: async (userIds) => {
          seen.push(userIds);
          return new Map([
            ["user-a", { gridState: false }],
            ["user-b", { gridState: true }],
          ]);
        },
      },
    }),
  );
  assert.equal(result, true);
  assert.deepEqual(seen, [["user-a", "user-b"]]);
});

test("GetExtGridStateRequest resolves false without a building", async () => {
  const request = new GetExtGridStateRequest("1");
  assert.equal(await request.resolve(makeContext()), false);
});

test("GetExtGridStateRequest resolves false without reporter users", async () => {
  const request = new GetExtGridStateRequest(STATION_ID);
  const result = await request.resolve(
    makeContext({
      buildings: {
        getBuildingByStationId: async () => ({ reportUserIds: [] }),
      },
    }),
  );
  assert.equal(result, false);
});

test("GetExtGridStateRequest resolves false when no reporter has grid state", async () => {
  const request = new GetExtGridStateRequest(STATION_ID);
  const result = await request.resolve(
    makeContext({
      buildings: {
        getBuildingByStationId: async () => ({ reportUserIds: ["user123"] }),
      },
      extData: {
        getLastExtDataByUserIds: async () =>
          new Map([["user123", { gridState: false }]]),
      },
    }),
  );
  assert.equal(result, false);
});

test("createRequest round-trips every request name", () => {
  for (const [name, params] of Object.entries(REQUEST_PARAM_NAMES)) {
    const fields: Record<string, unknown> = { station_id: "1" };
    for (const param of params) {
      if (param === "start_date") {
        fields[param] = new Date("2026-01-01T00:00:00Z");
      } else if (param === "column") {
        fields[param] = "consumption_power";
      } else if (param === "minutes") {
        fields[param] = 30;
      }
    }
    assert.equal(createRequest(name, fields).name, name);
  }
});

test("createRequest rejects an unknown name", () => {
  assert.throws(() => createRequest("nope", {}), /Unknown template request/);
});

test("describeRequest renders None for a null field", () => {
  assert.equal(
    describeRequest("get_average_all", { station_id: 1, start_date: null }),
    "get_average_all(station_id=1, start_date=None)",
  );
});

test("requestKey is the canonical description", () => {
  const request = new AssumedStateRequest("1");
  assert.equal(requestKey(request), request.describe());
});

test("bindRequest fills positional arguments in Collect mode", () => {
  const collector = new TemplateRequestContext();
  const bound = bindRequest(
    "get_average",
    REQUEST_PARAM_NAMES.get_average,
    { station_id: 1 },
    collector,
    TemplateMethodMode.Collect,
    createRequest,
  );

  const result = bound(
    "consumption_power",
    new Date("2026-01-01T00:00:00Z"),
  ) as AverageRequest;
  assert.equal(result.column, "consumption_power");
  assert.equal(result.stationId, "1");
});

test("bindRequest maps the remaining positional arguments in order", () => {
  const collector = new TemplateRequestContext();
  const bound = bindRequest(
    "get_average_minutes",
    REQUEST_PARAM_NAMES.get_average_minutes,
    { station_id: 1 },
    collector,
    TemplateMethodMode.Collect,
    createRequest,
  );

  const result = bound("battery_power", 5) as AverageMinutesRequest;
  assert.equal(result.column, "battery_power");
  assert.equal(result.minutes, 5);
});

test("the collector deduplicates identical requests", async () => {
  const collector = new TemplateRequestContext();
  collector.addRequest(new AssumedStateRequest("1"));
  collector.addRequest(new AssumedStateRequest("1"));

  let resolved = 0;
  await collector.resolveRequests(
    makeContext({
      stationsData: {
        getAverageColumn: async () => 0,
        getLastStationData: async () => null,
        getAssumedConnectionStatus: async () => {
          resolved += 1;
          return "NORMAL";
        },
      },
    }),
  );
  assert.equal(resolved, 1);
});

test("the collector reports a request that resolved to null", async () => {
  const collector = new TemplateRequestContext();
  collector.addRequest(new AssumedStateRequest("1"));

  await assert.rejects(
    collector.resolveRequests(
      makeContext({
        stationsData: {
          getAverageColumn: async () => 0,
          getLastStationData: async () => null,
          getAssumedConnectionStatus: async () => null as never,
        },
      }),
    ),
    /No resolved value for request/,
  );
});

test("the collector reports a request read before it was resolved", () => {
  const collector = new TemplateRequestContext();
  const request = new AssumedStateRequest("1");
  collector.addRequest(request);

  assert.throws(
    () => collector.getResolvedValue(request),
    /No resolved value for request/,
  );
});

test("the collector records data only when asked", async () => {
  const collecting = new TemplateRequestContext(true);
  const request = new AssumedStateRequest("1");
  collecting.addRequest(request);
  await collecting.resolveRequests(makeContext());
  assert.deepEqual(collecting.collectedData, [
    { request: request.describe(), value: "NORMAL" },
  ]);

  const quiet = new TemplateRequestContext(false);
  quiet.addRequest(new AssumedStateRequest("1"));
  await quiet.resolveRequests(makeContext());
  assert.deepEqual(quiet.collectedData, []);
});

test("getResolvedValue exposes the resolved value", async () => {
  const collector = new TemplateRequestContext();
  const request = new AssumedStateRequest("1");
  collector.addRequest(request);
  await collector.resolveRequests(makeContext());

  assert.equal(collector.getResolvedValue(request).valueOf(), "NORMAL");
});
