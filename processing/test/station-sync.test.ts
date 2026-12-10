import assert from "node:assert/strict";
import { test } from "node:test";
import { SecretCipher } from "@svitlo-power/shared-typescript";
import type { DeyeStationList } from "@svitlo-power/shared-typescript";
import { StationSyncService } from "../src/stations/station-sync.service.js";
import { StationSyncJob } from "../src/scheduler/jobs/station-sync.job.js";
import { StationSyncController } from "../src/http/station-sync.controller.js";
import type { ProcessingLease } from "../src/lease/processing-lease.service.js";
import type { MetricsService } from "../src/metrics/metrics.service.js";
import type { StationConnectionRecord } from "../src/database/repositories/station-connections.repository.js";
import type { StationRecord } from "../src/database/repositories/stations.repository.js";

const SECRET_KEY = "test-secret-key";

function metrics() {
  const calls: Array<[string, ...unknown[]]> = [];
  const recorder = {
    calls,
    observeStationSyncDuration: (_seconds: number) =>
      calls.push(["observeStationSyncDuration", _seconds]),
    stationSyncError: (_errorType: string) =>
      calls.push(["stationSyncError", _errorType]),
    stationSyncStations: (_result: string, _count: number) =>
      calls.push(["stationSyncStations", _result, _count]),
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

function connection(
  overrides: Partial<StationConnectionRecord> = {},
): StationConnectionRecord {
  const cipher = new SecretCipher(SECRET_KEY);
  return {
    id: "conn-1",
    name: "Home",
    baseUrl: "http://deye.example.com",
    appId: "app1",
    appSecret: cipher.encrypt("app-secret"),
    email: "test@test.com",
    password: cipher.encrypt("password"),
    syncStationsOnPoll: false,
    ...overrides,
  };
}

function connections(list: StationConnectionRecord[]) {
  return {
    getConnections: async () => list,
  } as unknown as {
    getConnections: () => Promise<StationConnectionRecord[]>;
  };
}

function deyeStation(id: number) {
  return {
    id,
    name: `Station ${id}`,
    connectionStatus: "NORMAL" as const,
    contactPhone: "",
    createdDate: 1_700_000_000,
    gridInterconnectionType: "BATTERY_BACKUP",
    installedCapacity: 50,
    lastUpdateTime: 1_700_000_100,
    locationAddress: "Kyiv",
    locationLat: 50.45,
    locationLng: 30.52,
    ownerName: null,
    regionNationId: 232,
    regionTimezone: "Europe/Kyiv",
    startOperatingTime: 1_699_000_000,
  };
}

function stationList(
  stations: ReturnType<typeof deyeStation>[],
): DeyeStationList {
  return {
    code: "0",
    msg: "ok",
    requestId: "req-1",
    stationList: stations,
    success: true,
    total: stations.length,
  };
}

function fakeClient(list: DeyeStationList | null) {
  return {
    init: async () => undefined,
    shutdown: async () => undefined,
    refreshToken: async () => undefined,
    request: async () => null,
    getStationList: async () => list,
    getStationData: async () => null,
  };
}

function stationsRepo(
  overrides: {
    byDeyeId?: Map<number, StationRecord>;
    byId?: Map<string, StationRecord>;
    addResult?: StationRecord | null;
  } = {},
) {
  const added: Array<{ deyeId: number; connectionId: string }> = [];
  return {
    added,
    getStationByDeyeId: async (deyeId: number) =>
      overrides.byDeyeId?.get(deyeId) ?? null,
    getStation: async (id: string) => overrides.byId?.get(id) ?? null,
    addStation: async (station: { id: number }, connectionId: string) => {
      added.push({ deyeId: station.id, connectionId });
      return overrides.addResult === undefined
        ? { id: `mongo-${station.id}`, stationId: station.id, connectionId }
        : overrides.addResult;
    },
  } as unknown as {
    getStationByDeyeId: (deyeId: number) => Promise<StationRecord | null>;
    getStation: (id: string) => Promise<StationRecord | null>;
    addStation: (
      station: { id: number },
      connectionId: string,
    ) => Promise<StationRecord | null>;
    added: Array<{ deyeId: number; connectionId: string }>;
  };
}

function makeService(
  overrides: {
    connections?: unknown;
    stations?: unknown;
    metrics?: ReturnType<typeof metrics>;
  } = {},
) {
  const config = { secretKey: SECRET_KEY };
  return new StationSyncService(
    config as never,
    (overrides.connections ?? connections([connection()])) as never,
    (overrides.stations ?? stationsRepo()) as never,
    overrides.metrics ?? metrics(),
  );
}

test("syncStations inserts new stations and updates known ones", async () => {
  const existing: StationRecord = {
    id: "mongo-1",
    stationId: 1,
    connectionId: "conn-1",
  };
  const repo = stationsRepo({
    byDeyeId: new Map([[1, existing]]),
  });
  const service = makeService({ stations: repo });

  const result = await service.syncStations(null, () =>
    fakeClient(stationList([deyeStation(1), deyeStation(2)])),
  );

  assert.equal(result.considered, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.inserted, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(repo.added, [
    { deyeId: 1, connectionId: "conn-1" },
    { deyeId: 2, connectionId: "conn-1" },
  ]);
});

test("syncStations only syncs the requested connections", async () => {
  const service = makeService({
    connections: connections([
      connection({ id: "conn-1" }),
      connection({ id: "conn-2", name: "Other" }),
    ]),
  });

  const result = await service.syncStations(["conn-2"], () =>
    fakeClient(stationList([deyeStation(9)])),
  );

  assert.equal(result.considered, 1);
  assert.equal(result.inserted, 1);
});

test("a SECRET_KEY mismatch fails loudly and is counted", async () => {
  const m = metrics();
  const service = makeService({
    connections: connections([
      connection({ appSecret: "not-a-valid-token", password: "also-invalid" }),
    ]),
    metrics: m,
  });

  const result = await service.syncStations(null, () =>
    fakeClient(stationList([deyeStation(1)])),
  );

  assert.equal(result.secretKeyMismatches, 1);
  assert.equal(result.inserted, 0);
  assert.ok(
    m.calls.some(([name]) => name === "stationSyncError"),
    "expected a stationSyncError metric call",
  );
});

test("a failed station write is counted, not thrown", async () => {
  const repo = stationsRepo({ addResult: null });
  const service = makeService({ stations: repo });

  const result = await service.syncStations(null, () =>
    fakeClient(stationList([deyeStation(1)])),
  );

  assert.equal(result.failed, 1);
  assert.equal(result.inserted, 0);
});

test("syncStationById syncs the owning connection and returns the station", async () => {
  const station: StationRecord = {
    id: "mongo-1",
    stationId: 1,
    connectionId: "conn-1",
  };
  const repo = stationsRepo({
    byId: new Map([["mongo-1", station]]),
    byDeyeId: new Map([[1, station]]),
  });
  const service = makeService({ stations: repo });

  const result = await service.syncStationById("mongo-1", () =>
    fakeClient(stationList([deyeStation(1)])),
  );

  assert.deepEqual(result, station);
  assert.deepEqual(repo.added, [{ deyeId: 1, connectionId: "conn-1" }]);
});

test("syncStationById returns null for an unknown station", async () => {
  const service = makeService({ stations: stationsRepo() });
  const result = await service.syncStationById("missing", () =>
    fakeClient(stationList([])),
  );
  assert.equal(result, null);
});

test("a failing connection does not abort the rest of the sync", async () => {
  const repo = stationsRepo();
  const m = metrics();
  const service = makeService({
    connections: connections([
      connection({ id: "conn-1", name: "Dead" }),
      connection({ id: "conn-2", name: "Alive" }),
    ]),
    stations: repo,
    metrics: m,
  });

  let factoryCalls = 0;
  const result = await service.syncStations(null, () => {
    factoryCalls += 1;
    if (factoryCalls === 1) {
      return {
        ...fakeClient(stationList([])),
        init: async () => {
          throw new Error("connection refused");
        },
      };
    }
    return fakeClient(stationList([deyeStation(7)]));
  });

  assert.equal(result.considered, 2);
  assert.equal(result.connectionFailures, 1);
  assert.equal(result.inserted, 1);
  assert.deepEqual(repo.added, [{ deyeId: 7, connectionId: "conn-2" }]);
  assert.ok(
    m.calls.some(
      ([name, errorType]) =>
        name === "stationSyncError" && errorType === "connection-failed",
    ),
    "expected a connection-failed metric call",
  );
});

test("syncStations pages through the full station list", async () => {
  const repo = stationsRepo();
  const service = makeService({ stations: repo });
  const pages: number[] = [];

  const result = await service.syncStations(null, () => ({
    ...fakeClient(null),
    getStationList: async (page: number) => {
      pages.push(page);
      if (page === 1) {
        return {
          ...stationList([deyeStation(1)]),
          total: 31,
        };
      }
      return {
        ...stationList([deyeStation(31)]),
        total: 31,
      };
    },
  }));

  assert.deepEqual(pages, [1, 2]);
  assert.equal(result.inserted, 2);
  assert.deepEqual(repo.added, [
    { deyeId: 1, connectionId: "conn-1" },
    { deyeId: 31, connectionId: "conn-1" },
  ]);
});

function makeJob(
  overrides: {
    config?: Record<string, unknown>;
    lease?: ReturnType<typeof lease>;
    connections?: unknown;
    sync?: unknown;
    refresh?: unknown;
    metrics?: ReturnType<typeof metrics>;
  } = {},
) {
  const config = {
    capabilities: { deyePolling: true },
    ...overrides.config,
  };
  return new StationSyncJob(
    config as never,
    overrides.lease ?? lease(),
    (overrides.connections ?? connections([connection()])) as never,
    (overrides.sync ?? {
      syncStations: async () => ({
        considered: 1,
        inserted: 1,
        updated: 0,
        failed: 0,
        secretKeyMismatches: 0,
      }),
    }) as never,
    (overrides.refresh ?? {
      request: async () => ({ published: true, version: 7, reason: null }),
    }) as never,
    overrides.metrics ?? metrics(),
  );
}

test("the station-sync tick is skipped while the flag is off", async () => {
  const job = makeJob({ config: { capabilities: { deyePolling: false } } });
  const result = await job.run();
  assert.equal(result.skipped, true);
  assert.equal(result.considered, 0);
});

test("a standby replica does not sync stations", async () => {
  const job = makeJob({
    lease: lease({ holder: false, acquire: async () => false }),
  });
  const result = await job.run();
  assert.equal(result.skipped, true);
});

test("the tick syncs only connections not flagged sync_stations_on_poll", async () => {
  const seen: string[][] = [];
  const job = makeJob({
    connections: connections([
      connection({ id: "conn-1", syncStationsOnPoll: false }),
      connection({ id: "conn-2", name: "Poll", syncStationsOnPoll: true }),
    ]),
    sync: {
      syncStations: async (ids: string[]) => {
        seen.push(ids);
        return {
          considered: ids.length,
          inserted: 0,
          updated: 0,
          failed: 0,
          secretKeyMismatches: 0,
        };
      },
    },
  });

  const result = await job.run();
  assert.equal(result.skipped, false);
  assert.deepEqual(seen, [["conn-1"]]);
});

test("the tick is a no-op when every connection syncs on poll", async () => {
  let syncCalls = 0;
  const job = makeJob({
    connections: connections([connection({ syncStationsOnPoll: true })]),
    sync: {
      syncStations: async () => {
        syncCalls += 1;
        return {
          considered: 0,
          inserted: 0,
          updated: 0,
          failed: 0,
          secretKeyMismatches: 0,
        };
      },
    },
  });

  const result = await job.run();
  assert.equal(result.skipped, false);
  assert.equal(syncCalls, 0);
});

function makeController(
  overrides: {
    config?: Record<string, unknown>;
    lease?: ReturnType<typeof lease>;
    sync?: unknown;
    refresh?: unknown;
    metrics?: ReturnType<typeof metrics>;
  } = {},
) {
  const config = {
    capabilities: { deyePolling: true },
    ...overrides.config,
  };
  return new StationSyncController(
    config as never,
    overrides.lease ?? lease(),
    (overrides.sync ?? {
      syncStationById: async () => ({
        id: "mongo-1",
        stationId: 1,
        connectionId: "conn-1",
      }),
    }) as never,
    (overrides.refresh ?? {
      request: async () => ({ published: true, version: 3, reason: null }),
    }) as never,
    overrides.metrics ?? metrics(),
  );
}

test("on-demand sync returns the station and refreshes the snapshot", async () => {
  const station: StationRecord = {
    id: "mongo-1",
    stationId: 1,
    connectionId: "conn-1",
  };
  let refreshCalls = 0;
  const controller = makeController({
    sync: { syncStationById: async () => station },
    refresh: {
      request: async () => {
        refreshCalls += 1;
        return { published: true, version: 3, reason: null };
      },
    },
  });

  const result = await controller.syncStation("mongo-1");
  assert.deepEqual(result, station);
  assert.equal(refreshCalls, 1);
});

test("on-demand sync answers 404 for an unknown station", async () => {
  const controller = makeController({
    sync: { syncStationById: async () => null },
  });

  await assert.rejects(controller.syncStation("missing"), (error: unknown) => {
    const status = (error as { getStatus?: () => number }).getStatus?.();
    return status === 404;
  });
});

test("on-demand sync is refused while the back-end owns station sync", async () => {
  let syncCalls = 0;
  const controller = makeController({
    config: { capabilities: { deyePolling: false } },
    sync: {
      syncStationById: async () => {
        syncCalls += 1;
        return null;
      },
    },
  });

  await assert.rejects(controller.syncStation("mongo-1"), (error: unknown) => {
    const status = (error as { getStatus?: () => number }).getStatus?.();
    return status === 503;
  });
  assert.equal(syncCalls, 0);
});

test("on-demand sync is refused while another replica holds the lease", async () => {
  let syncCalls = 0;
  const controller = makeController({
    lease: lease({ holder: false, acquire: async () => false }),
    sync: {
      syncStationById: async () => {
        syncCalls += 1;
        return null;
      },
    },
  });

  await assert.rejects(controller.syncStation("mongo-1"), (error: unknown) => {
    const status = (error as { getStatus?: () => number }).getStatus?.();
    return status === 409;
  });
  assert.equal(syncCalls, 0);
});
