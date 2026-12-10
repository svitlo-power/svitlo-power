import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OutageScheduleFetchJob,
  asId,
  OUTAGES_SCHEDULE_DSO_SETTING_KEY,
  OUTAGES_SCHEDULE_REGION_SETTING_KEY,
} from "../src/outages/outage-schedule-fetch.job.js";
import type { ProcessingLease } from "../src/lease/processing-lease.service.js";
import type { MetricsService } from "../src/metrics/metrics.service.js";

function metrics() {
  const calls: Array<[string, ...unknown[]]> = [];
  const recorder = {
    calls,
    observeOutageScheduleFetchDuration: (_seconds: number) =>
      calls.push(["observeOutageScheduleFetchDuration", _seconds]),
    outageScheduleFetchError: (_errorType: string) =>
      calls.push(["outageScheduleFetchError", _errorType]),
    outageScheduleFetchRun: (_result: string) =>
      calls.push(["outageScheduleFetchRun", _result]),
    refreshNotification: (_reason: string) =>
      calls.push(["refreshNotification", _reason]),
    refreshNotificationError: (_reason: string) =>
      calls.push(["refreshNotificationError", _reason]),
    setRefreshAcknowledgement: (_version: number, _seconds: number) =>
      calls.push(["setRefreshAcknowledgement", _version, _seconds]),
    jobExecution: () => undefined,
  };
  return recorder as unknown as MetricsService & typeof recorder;
}

function lease(
  overrides: { holder?: boolean; acquire?: () => Promise<boolean> } = {},
) {
  return {
    isHolder: overrides.holder === undefined ? true : overrides.holder,
    acquire: async () => (overrides.acquire ? overrides.acquire() : true),
    startScoped: () => undefined,
    stopRenewing: () => undefined,
  } as unknown as ProcessingLease;
}

interface FakeSettings {
  enabled: boolean;
  region: unknown;
  dso: unknown;
}

function settings(fake: FakeSettings) {
  const setValueCalls: Array<[string, unknown]> = [];
  const saveSettingCalls: Array<[string, unknown]> = [];
  return {
    setValueCalls,
    saveSettingCalls,
    getBoolean: async () => fake.enabled,
    getValue: async (key: string) =>
      key === OUTAGES_SCHEDULE_REGION_SETTING_KEY ? fake.region : fake.dso,
    setValue: async (key: string, value: unknown) => {
      setValueCalls.push([key, value]);
      return { key, value };
    },
    saveSetting: async (key: string, fields: unknown) => {
      saveSettingCalls.push([key, fields]);
    },
  } as unknown as {
    getBoolean: (key: string, fallback: boolean) => Promise<boolean>;
    getValue: <T>(key: string, fallback: T) => Promise<T>;
    setValue: (key: string, value: unknown) => Promise<unknown>;
    saveSetting: (key: string, fields: unknown) => Promise<void>;
    setValueCalls: Array<[string, unknown]>;
    saveSettingCalls: Array<[string, unknown]>;
  };
}

function schedules() {
  const written: unknown[] = [];
  return {
    written,
    setSchedule: async (schedule: unknown) => {
      written.push(schedule);
    },
  } as unknown as {
    setSchedule: (schedule: unknown) => Promise<void>;
    written: unknown[];
  };
}

function redis() {
  const published: Array<[string, string]> = [];
  return {
    published,
    publish: async (channel: string, message: string) => {
      published.push([channel, message]);
      return 1;
    },
  } as unknown as {
    publish: (channel: string, message: string) => Promise<number>;
    published: Array<[string, string]>;
  };
}

function refresh() {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    request: async () => {
      calls += 1;
      return { published: true, version: 5, reason: null };
    },
  } as unknown as {
    request: (
      reason: string,
      requestedBy?: string,
    ) => Promise<{
      published: boolean;
      version: number;
      reason: string | null;
    }>;
    calls: number;
  };
}

const KYIV_REGIONS = [
  {
    id: 25,
    value: "Київ",
    label: "Київ",
    dsos: [{ id: 902, name: "ДТЕК Київські електромережі" }],
  },
];

function makeJob(
  overrides: {
    config?: Record<string, unknown>;
    lease?: ReturnType<typeof lease>;
    settings?: unknown;
    schedules?: unknown;
    redis?: unknown;
    refresh?: unknown;
    metrics?: ReturnType<typeof metrics>;
    yasno?: unknown;
  } = {},
) {
  const config = {
    capabilities: { outageScheduleFetch: true },
    ...overrides.config,
  };
  const job = new OutageScheduleFetchJob(
    config as never,
    overrides.lease ?? lease(),
    (overrides.redis ?? redis()) as never,
    (overrides.settings ??
      settings({ enabled: true, region: 25, dso: 902 })) as never,
    (overrides.schedules ?? schedules()) as never,
    (overrides.refresh ?? refresh()) as never,
    overrides.metrics ?? metrics(),
  );
  if (overrides.yasno !== undefined) {
    (job as unknown as { yasno: unknown }).yasno = overrides.yasno;
  }
  return job;
}

function yasnoClient(
  overrides: {
    regions?: unknown;
    schedule?: unknown;
    regionsError?: Error;
    scheduleError?: Error;
  } = {},
) {
  return {
    fetchRegions: async () => {
      if (overrides.regionsError) throw overrides.regionsError;
      return overrides.regions ?? KYIV_REGIONS;
    },
    fetchSchedule: async () => {
      if (overrides.scheduleError) throw overrides.scheduleError;
      return (
        overrides.schedule ?? {
          "41.1": {
            days: [
              {
                slots: [{ start: 0, end: 4, type: "Definite" }],
                date: "2026-12-09T00:00:00Z",
                status: "ScheduleApplies",
              },
            ],
            updatedOn: "2026-12-09T10:00:00Z",
          },
        }
      );
    },
  };
}

test("asId mirrors the legacy helper", () => {
  assert.equal(asId(true), null);
  assert.equal(asId(25), 25);
  assert.equal(asId("25"), 25);
  assert.equal(asId("0"), null);
  assert.equal(asId("Kyiv"), null);
  assert.equal(asId(null), null);
  assert.equal(asId(undefined), null);
});

test("the tick is skipped while the flag is off", async () => {
  const job = makeJob({
    config: { capabilities: { outageScheduleFetch: false } },
  });
  const result = await job.run();
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "flag-off");
});

test("a standby replica does not fetch", async () => {
  const job = makeJob({
    lease: lease({ holder: false, acquire: async () => false }),
  });
  const result = await job.run();
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "no-lease");
});

test("name-valued settings are rewritten to numeric ids and the schedule is fetched", async () => {
  const fakeSettings = settings({
    enabled: true,
    region: "Kyiv",
    dso: "Yasno",
  });
  const fakeSchedules = schedules();
  const fakeRedis = redis();
  const fakeRefresh = refresh();
  const job = makeJob({
    settings: fakeSettings,
    schedules: fakeSchedules,
    redis: fakeRedis,
    refresh: fakeRefresh,
    yasno: yasnoClient(),
  });

  const result = await job.run();

  assert.equal(result.reason, "updated");
  assert.equal(result.regionId, 25);
  assert.equal(result.providerId, 902);
  assert.equal(result.queuesWritten, 1);
  assert.deepEqual(fakeSettings.setValueCalls, [
    [OUTAGES_SCHEDULE_REGION_SETTING_KEY, 25],
    [OUTAGES_SCHEDULE_DSO_SETTING_KEY, 902],
  ]);
  assert.deepEqual(fakeSettings.saveSettingCalls, [
    [OUTAGES_SCHEDULE_REGION_SETTING_KEY, { setting_type: "number" }],
    [OUTAGES_SCHEDULE_DSO_SETTING_KEY, { setting_type: "number" }],
  ]);
  assert.equal(fakeSchedules.written.length, 1);
  assert.equal(fakeRedis.published.length, 1);
  assert.equal(fakeRedis.published[0]?.[0], "sse_public");
  assert.match(fakeRedis.published[0]?.[1] ?? "", /outages_updated/);
  assert.equal(fakeRefresh.calls, 1);
});

test("a disabled schedule still migrates legacy location names without fetching", async () => {
  const fakeSettings = settings({
    enabled: false,
    region: "Kyiv",
    dso: "Yasno",
  });
  const fakeSchedules = schedules();
  let scheduleCalls = 0;
  const job = makeJob({
    settings: fakeSettings,
    schedules: fakeSchedules,
    yasno: {
      fetchRegions: async () => KYIV_REGIONS,
      fetchSchedule: async () => {
        scheduleCalls += 1;
        return {};
      },
    },
  });

  const result = await job.run();

  assert.equal(result.reason, "disabled");
  assert.deepEqual(fakeSettings.setValueCalls, [
    [OUTAGES_SCHEDULE_REGION_SETTING_KEY, 25],
    [OUTAGES_SCHEDULE_DSO_SETTING_KEY, 902],
  ]);
  assert.equal(scheduleCalls, 0);
  assert.equal(fakeSchedules.written.length, 0);
});

test("missing region or provider settings skip the fetch", async () => {
  const job = makeJob({
    settings: settings({ enabled: true, region: "", dso: "" }),
    yasno: yasnoClient(),
  });
  const result = await job.run();
  assert.equal(result.reason, "unconfigured");
});

test("an unknown region or provider skips the fetch", async () => {
  for (const [region, dso] of [
    ["Missing", "Any"],
    ["Київ", "Missing"],
  ] as const) {
    const fakeSchedules = schedules();
    const job = makeJob({
      settings: settings({ enabled: true, region, dso }),
      schedules: fakeSchedules,
      yasno: yasnoClient(),
    });
    const result = await job.run();
    assert.equal(result.queuesWritten, 0);
    assert.equal(fakeSchedules.written.length, 0);
    assert.ok(
      result.reason === "region-unavailable" ||
        result.reason === "provider-unavailable",
      `expected unavailable reason, got ${result.reason}`,
    );
  }
});

test("a region discovery failure is logged and skips the fetch", async () => {
  const fakeSchedules = schedules();
  const job = makeJob({
    settings: settings({ enabled: true, region: "Kyiv", dso: "Yasno" }),
    schedules: fakeSchedules,
    yasno: yasnoClient({ regionsError: new Error("offline") }),
  });

  const result = await job.run();
  assert.equal(result.reason, "discovery-failed");
  assert.equal(fakeSchedules.written.length, 0);
});

test("numeric settings are not rewritten", async () => {
  const fakeSettings = settings({ enabled: true, region: 25, dso: 902 });
  const job = makeJob({
    settings: fakeSettings,
    yasno: yasnoClient(),
  });

  const result = await job.run();
  assert.equal(result.reason, "updated");
  assert.deepEqual(fakeSettings.setValueCalls, []);
});
