import assert from "node:assert/strict";
import { test } from "node:test";
import {
  YasnoClient,
  YASNO_HEADERS,
  YASNO_TIMEOUT_MS,
  fetchYasnoJson,
  normaliseRegions,
  normaliseSchedule,
} from "../src/outages-schedule/client.js";
import {
  parseSchedulesResponse,
  YasnoValidationError,
} from "../src/outages-schedule/models.js";

const originalFetch = globalThis.fetch;

function installFetch(fetchImpl: typeof globalThis.fetch): void {
  globalThis.fetch = fetchImpl;
}

function uninstallFetch(): void {
  globalThis.fetch = originalFetch;
}

function mockResponse(status: number, json: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => json,
    headers: new Headers(),
  } as unknown as Response;
}

test("fetchYasnoJson sends the Yasno headers and a 10s timeout", async () => {
  let seenUrl: string | undefined;
  let seenInit: RequestInit | undefined;
  installFetch(async (input, init) => {
    seenUrl = String(input);
    seenInit = init;
    return mockResponse(200, { ok: true });
  });
  try {
    const result = await fetchYasnoJson("https://yasno.example/data");
    assert.deepEqual(result, { ok: true });
    assert.equal(seenUrl, "https://yasno.example/data");
    assert.equal(seenInit?.headers?.["Accept" as never], "application/json");
    assert.equal(
      (seenInit?.headers as Record<string, string>)["User-Agent"],
      YASNO_HEADERS["User-Agent"],
    );
    assert.ok(seenInit?.signal instanceof AbortSignal);
    assert.equal(YASNO_TIMEOUT_MS, 10_000);
  } finally {
    uninstallFetch();
  }
});

test("fetchYasnoJson throws on a non-2xx response", async () => {
  installFetch(async () => mockResponse(500, {}));
  try {
    await assert.rejects(
      fetchYasnoJson("https://yasno.example/data"),
      /HTTP 500/,
    );
  } finally {
    uninstallFetch();
  }
});

test("normaliseRegions normalises the supported payload shapes", () => {
  const result = normaliseRegions({
    regions: [
      {
        id: "25",
        value: "Kyiv",
        dsos: [
          { id: "902", name: "Yasno" },
          { dsoId: "903", value: "Other" },
          { id: null, name: "Missing id" },
          "not a provider",
        ],
      },
      {
        regionId: 26,
        regionName: "Lviv",
        providers: [{ dsoId: 904, value: "Lviv DSO" }],
      },
      { id: 27 },
      null,
    ],
  });

  assert.deepEqual(result, [
    {
      id: 25,
      value: "Kyiv",
      label: "Kyiv",
      dsos: [
        { id: 902, name: "Yasno" },
        { id: 903, name: "Other" },
      ],
    },
    {
      id: 26,
      value: "Lviv",
      label: "Lviv",
      dsos: [{ id: 904, name: "Lviv DSO" }],
    },
  ]);
});

test("normaliseRegions falls through falsy values like Python's or-chain", () => {
  const result = normaliseRegions([
    {
      id: 0,
      regionId: 25,
      value: "",
      name: "Kyiv",
      dsos: [
        { id: 0, dsoId: 902, name: "", value: "Yasno" },
        { id: 903, name: "Other" },
      ],
    },
  ]);

  assert.deepEqual(result, [
    {
      id: 25,
      value: "Kyiv",
      label: "Kyiv",
      dsos: [
        { id: 902, name: "Yasno" },
        { id: 903, name: "Other" },
      ],
    },
  ]);
});

test("getRegions serves the cache within the TTL and refetches after it", async () => {
  let now = 1_000_000;
  let calls = 0;
  const client = new YasnoClient({
    now: () => now,
    fetchJson: async () => {
      calls += 1;
      return [{ id: 25, value: "Kyiv", dsos: [] }];
    },
  });

  await client.getRegions();
  await client.getRegions();
  assert.equal(calls, 1);

  now += 300_001;
  await client.getRegions();
  assert.equal(calls, 2);
});

test("normaliseRegions rejects an unexpected payload", () => {
  assert.throws(
    () => normaliseRegions({ regions: "invalid" }),
    (error: unknown) =>
      error instanceof YasnoValidationError &&
      /Unexpected regions response/.test(error.message),
  );
});

test("fetchProvidersForRegion loads regions and reports an unknown region", async () => {
  let calls = 0;
  const client = new YasnoClient({
    fetchJson: async () => {
      calls += 1;
      return [{ id: 25, value: "Kyiv", dsos: [{ id: 902, name: "Yasno" }] }];
    },
  });

  assert.deepEqual(await client.fetchProvidersForRegion("Kyiv"), [
    { id: 902, name: "Yasno" },
  ]);
  assert.equal(calls, 1);

  await assert.rejects(
    client.fetchProvidersForRegion("Missing"),
    /Unknown YASNO region/,
  );
});

test("fetchProvidersForRegion reuses a recent region cache", async () => {
  let calls = 0;
  const client = new YasnoClient({
    fetchJson: async () => {
      calls += 1;
      return [{ id: 25, value: "Kyiv", dsos: [{ id: 902, name: "Yasno" }] }];
    },
  });
  await client.fetchRegions();
  assert.equal(calls, 1);

  assert.deepEqual(await client.fetchProvidersForRegion("Kyiv"), [
    { id: 902, name: "Yasno" },
  ]);
  assert.equal(calls, 1);
});

test("fetchProvidersForRegion refreshes an expired region cache", async () => {
  let now = 1_000_000;
  let calls = 0;
  const client = new YasnoClient({
    now: () => now,
    fetchJson: async () => {
      calls += 1;
      return calls === 1
        ? [{ id: 25, value: "Kyiv", dsos: [{ id: 902, name: "Yasno" }] }]
        : [{ id: 26, value: "Lviv", dsos: [{ id: 904, name: "Lviv DSO" }] }];
    },
  });
  await client.fetchRegions();
  now += 300_001;

  assert.deepEqual(await client.fetchProvidersForRegion("Lviv"), [
    { id: 904, name: "Lviv DSO" },
  ]);
  assert.equal(calls, 2);
});

test("getProvidersForRegion requires regions to be fetched", () => {
  const client = new YasnoClient({ fetchJson: async () => [] });
  assert.throws(
    () => client.getProvidersForRegion("Kyiv"),
    /Regions have not been fetched/,
  );
});

test("fetchQueues supports object and list payloads", async () => {
  const objectClient = new YasnoClient({
    fetchJson: async () => ({ "1.1": {}, "1.2": {} }),
  });
  assert.deepEqual(await objectClient.fetchQueues(25, 902), ["1.1", "1.2"]);

  const listClient = new YasnoClient({
    fetchJson: async () => [
      { name: "2.1" },
      { value: "2.2" },
      { name: "" },
      null,
    ],
  });
  assert.deepEqual(await listClient.fetchQueues(25, 902), ["2.1", "2.2"]);
});

test("fetchQueues rejects an unexpected payload", async () => {
  const client = new YasnoClient({ fetchJson: async () => "invalid" });
  await assert.rejects(
    client.fetchQueues(25, 902),
    (error: unknown) =>
      error instanceof YasnoValidationError &&
      /Unexpected queues response/.test(error.message),
  );
});

test("parseSchedulesResponse keeps only Definite slots", () => {
  const parsed = parseSchedulesResponse({
    "41.1": {
      days: [
        {
          slots: [
            { start: 0, end: 4, type: "Definite" },
            { start: 4, end: 8, type: "NotPlanned" },
          ],
          date: "2026-12-09T00:00:00Z",
          status: "ScheduleApplies",
        },
      ],
      updatedOn: "2026-12-09T10:00:00Z",
    },
  });

  assert.deepEqual(parsed["41.1"]?.days[0]?.slots, [
    { start: 0, end: 4, type: "Definite" },
  ]);
});

test("parseSchedulesResponse rejects fractional slot bounds", () => {
  assert.throws(
    () =>
      parseSchedulesResponse({
        q: {
          days: [
            {
              slots: [{ start: 0, end: 1.5, type: "Definite" }],
              date: "2026-12-09T00:00:00Z",
              status: "ScheduleApplies",
            },
          ],
          updatedOn: "2026-12-09T10:00:00Z",
        },
      }),
    YasnoValidationError,
  );
});

test("parseSchedulesResponse rejects an invalid day date", () => {
  assert.throws(
    () =>
      parseSchedulesResponse({
        q: {
          days: [{ slots: [], date: "not a date", status: "ScheduleApplies" }],
          updatedOn: "2026-12-09T10:00:00Z",
        },
      }),
    YasnoValidationError,
  );
});

test("normaliseSchedule orders today before tomorrow and marks far days waiting", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const result = normaliseSchedule(
    {
      "41.1": {
        today: {
          date: "2026-12-09T00:00:00Z",
          slots: [{ start: 0, end: 4, type: "Definite" }],
          status: "ScheduleApplies",
        },
        tomorrow: {
          date: "2026-12-10T00:00:00Z",
          slots: [{ start: 0, end: 4, type: "NotPlanned" }],
          status: "ScheduleApplies",
        },
        updatedOn: "2026-12-09T10:00:00Z",
      },
      "41.2": {
        today: {
          date: "2026-12-20T00:00:00Z",
          slots: [{ start: 0, end: 4, type: "Definite" }],
          status: "ScheduleApplies",
        },
        updatedOn: "2026-12-09T10:00:00Z",
      },
    },
    now,
  );

  assert.equal(result["41.1"]?.days.length, 2);
  assert.equal(result["41.1"]?.days[0]?.date, "2026-12-09T00:00:00Z");
  assert.deepEqual(result["41.1"]?.days[1]?.slots, []);
  assert.equal(result["41.2"]?.days[0]?.status, "WaitingForSchedule");
});

test("fetchSchedule fetches the planned-outages URL for the region and DSO", async () => {
  let seenUrl = "";
  const client = new YasnoClient({
    fetchJson: async (url) => {
      seenUrl = url;
      return {
        "41.1": {
          today: {
            date: "2026-12-09T00:00:00Z",
            slots: [{ start: 0, end: 4, type: "Definite" }],
            status: "ScheduleApplies",
          },
          updatedOn: "2026-12-09T10:00:00Z",
        },
      };
    },
  });

  const result = await client.fetchSchedule(
    25,
    902,
    new Date("2026-12-09T12:00:00Z"),
  );
  assert.equal(
    seenUrl,
    "https://app.yasno.ua/api/blackout-service/public/shutdowns/regions/25/dsos/902/planned-outages",
  );
  assert.equal(result["41.1"]?.days[0]?.status, "ScheduleApplies");
});
