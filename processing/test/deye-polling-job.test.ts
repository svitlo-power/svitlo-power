import assert from "node:assert/strict";
import { test } from "node:test";
import { DeyePollingJob } from "../src/scheduler/jobs/deye-polling.job.js";
import type { ProcessingLease } from "../src/lease/processing-lease.service.js";
import type { MetricsService } from "../src/metrics/metrics.service.js";
import type { StationConnectionRecord } from "../src/database/repositories/station-connections.repository.js";
import type { StationRecord } from "../src/database/repositories/stations.repository.js";

interface FakeConnection {
  id: string;
  name: string;
  baseUrl: string;
  appId: string;
  appSecret: string;
  email: string;
  password: string;
}

interface FakeStation {
  id: string;
  stationId: number | null;
  connectionId: string | null;
}

function metrics() {
  const calls: Array<[string, ...unknown[]]> = [];
  const recorder = {
    calls,
    observeDeyePollingDuration: (_seconds: number) =>
      calls.push(["observeDeyePollingDuration", _seconds]),
    deyePollingError: (_errorType: string) =>
      calls.push(["deyePollingError", _errorType]),
    jobExecution: () => undefined,
  };
  return recorder as unknown as MetricsService & typeof recorder;
}

function lease(
  overrides: {
    holder?: boolean;
    acquire?: () => Promise<boolean>;
  } = {},
) {
  return {
    isHolder: overrides.holder === undefined ? true : overrides.holder,
    acquire: async () => (overrides.acquire ? overrides.acquire() : true),
    startScoped: () => undefined,
    stopRenewing: () => undefined,
  } as unknown as ProcessingLease;
}

function connections(
  overrides: {
    list?: FakeConnection[];
  } = {},
) {
  return {
    getConnections: async () => overrides.list ?? [],
  } as unknown as {
    getConnections: () => Promise<StationConnectionRecord[]>;
  };
}

function stations(overrides: { list?: FakeStation[] } = {}) {
  return {
    getStations: async () => overrides.list ?? [],
  } as unknown as {
    getStations: () => Promise<StationRecord[]>;
  };
}

function stationData(
  overrides: {
    fail?: boolean;
  } = {},
) {
  const added: Array<{ stationId: string; lastUpdateTime: Date }> = [];
  return {
    addStationData: async (
      _stationId: string,
      data: { lastUpdateTime: Date },
    ) => {
      if (overrides.fail) throw new Error("mongo down");
      added.push({
        stationId: _stationId,
        lastUpdateTime: data.lastUpdateTime,
      });
    },
    get added() {
      return added;
    },
  } as unknown as {
    addStationData: (
      stationId: string,
      data: { lastUpdateTime: Date },
    ) => Promise<void>;
    get added(): Array<{ stationId: string; lastUpdateTime: Date }>;
  };
}

function makeJob(
  overrides: {
    config?: Record<string, unknown>;
    lease?: ReturnType<typeof lease>;
    connections?: unknown;
    stations?: unknown;
    stationData?: unknown;
    metrics?: ReturnType<typeof metrics>;
  } = {},
) {
  const config = {
    capabilities: {
      deyePolling: true,
    },
    secretKey: "test-secret-key",
    ...overrides.config,
  };
  return new DeyePollingJob(
    config as never,
    overrides.lease ?? lease(),
    (overrides.connections ?? connections()) as never,
    (overrides.stations ?? stations()) as never,
    (overrides.stationData ?? stationData()) as never,
    overrides.metrics ?? metrics(),
  );
}

test("the tick is skipped while the flag is off", async () => {
  const sd = stationData();
  const instance = makeJob({
    config: { capabilities: { deyePolling: false } },
    stationData: sd,
  });

  const result = await instance.run();

  assert.equal(result.skipped, true);
  assert.equal(result.considered, 0);
  assert.deepEqual(sd.added, []);
});

test("a standby replica does not poll", async () => {
  const sd = stationData();
  const instance = makeJob({
    lease: lease({ holder: false, acquire: async () => false }),
    stationData: sd,
  });

  const result = await instance.run();

  assert.equal(result.skipped, true);
  assert.deepEqual(sd.added, []);
});

test("a SECRET_KEY mismatch fails loudly and is counted", async () => {
  const conn: FakeConnection = {
    id: "conn-1",
    name: "Home",
    baseUrl: "http://deye.example.com",
    appId: "app1",
    appSecret: "not-a-valid-token",
    email: "test@test.com",
    password: "also-invalid",
  };

  const m = metrics();
  const instance = makeJob({
    connections: connections({ list: [conn] }),
    metrics: m,
  });

  const result = await instance.run();

  assert.equal(result.skipped, false);
  assert.equal(result.secretKeyMismatches, 1);
  assert.equal(result.stationsUpdated, 0);
  assert.ok(
    m.calls.some(([name]) => name === "deyePollingError"),
    "expected a deyePollingError metric call",
  );
});

test("a connection with no stations still counts as considered", async () => {
  const { SecretCipher } = await import("@svitlo-power/shared-typescript");
  const cipher = new SecretCipher("test-secret-key");
  const conn: FakeConnection = {
    id: "conn-1",
    name: "Home",
    baseUrl: "http://deye.example.com",
    appId: "app1",
    appSecret: cipher.encrypt("app-secret"),
    email: "test@test.com",
    password: cipher.encrypt("password"),
  };

  const instance = makeJob({
    connections: connections({ list: [conn] }),
    stations: stations({ list: [] }),
  });

  const result = await instance.run();

  assert.equal(result.considered, 1);
  assert.equal(result.stationsUpdated, 0);
});

test("a station with no Deye id is skipped", async () => {
  const { SecretCipher } = await import("@svitlo-power/shared-typescript");
  const cipher = new SecretCipher("test-secret-key");
  const conn: FakeConnection = {
    id: "conn-1",
    name: "Home",
    baseUrl: "http://deye.example.com",
    appId: "app1",
    appSecret: cipher.encrypt("app-secret"),
    email: "test@test.com",
    password: cipher.encrypt("password"),
  };
  const station: FakeStation = {
    id: "station-1",
    stationId: null,
    connectionId: "conn-1",
  };

  let stationDataCalls = 0;
  const sd = stationData();
  sd.addStationData = async () => {
    stationDataCalls += 1;
  };

  const instance = makeJob({
    connections: connections({ list: [conn] }),
    stations: stations({ list: [station] }),
    stationData: sd as never,
  });

  const result = await instance.run();

  assert.equal(result.stationsUpdated, 0);
  assert.equal(stationDataCalls, 0);
});
