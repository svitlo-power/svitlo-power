import assert from "node:assert/strict";
import { test } from "node:test";
import { PingCheckJob } from "../src/ext-device/ping-check.job.js";
import type { ExtDeviceRecord } from "../src/database/repositories/ext-devices.repository.js";
import type { ExtDataRecord } from "../src/database/repositories/ext-data.repository.js";

/**
 * The Processor's ext-device ping tick.
 *
 * The legacy 30-second job stays on the back-end while the flag is off, so the
 * two must never both write: these tests pin the flag gate, the lease fence and
 * the "write only on change" rule #221's shadow validation depends on.
 */

const NOW = new Date("2026-12-06T12:00:00.000Z");
const USER = "507f1f77bcf86cd799439001";

function extDevice(overrides: Partial<ExtDeviceRecord> = {}): ExtDeviceRecord {
  return {
    id: "507f1f77bcf86cd799439010",
    macAddress: "00:11:22:33:44:55",
    fwVersion: "1.0.0",
    fsVersion: "2.0.0",
    uptime: 3600,
    updatedAt: new Date(NOW.getTime() - 5_000),
    userId: USER,
    ...overrides,
  };
}

function extData(gridState: boolean): ExtDataRecord {
  return {
    id: "507f1f77bcf86cd799439020",
    userId: USER,
    gridState,
    receivedAt: NOW,
  };
}

function harness(
  overrides: {
    devices?: ExtDeviceRecord[];
    last?: ExtDataRecord | null;
    capability?: boolean;
    holder?: boolean;
    acquire?: () => Promise<boolean>;
    failDevices?: boolean;
    shadowMode?: boolean;
    comparison?: { compared: boolean; matches: number; mismatches: number };
    refresh?: {
      published: boolean;
      version: number;
      reason?: string;
    };
    failRefresh?: boolean;
  } = {},
) {
  const inserted: Array<[string, boolean, Date]> = [];
  const published: string[] = [];
  const leaseCalls: string[] = [];
  const compared: number[] = [];
  const refreshed: string[] = [];
  const acknowledged: number[] = [];
  const refreshErrors: string[] = [];

  const config = {
    capabilities: {
      pingCheck:
        overrides.capability === undefined ? true : overrides.capability,
    },
    shadowModeEnabled:
      overrides.shadowMode === undefined ? false : overrides.shadowMode,
  };

  const lease = {
    isHolder: overrides.holder === undefined ? true : overrides.holder,
    acquire: async () => {
      leaseCalls.push("acquire");
      return overrides.acquire ? overrides.acquire() : true;
    },
    startScoped: () => leaseCalls.push("startScoped"),
    stopRenewing: () => leaseCalls.push("stopRenewing"),
  };

  const redis = {
    publish: async (channel: string, payload: string) => {
      published.push(`${channel}:${payload}`);
      return 1;
    },
  };

  const devices = {
    getAllDevices: async () => {
      if (overrides.failDevices) throw new Error("mongo down");
      return overrides.devices ?? [extDevice()];
    },
  };

  const extDataRepo = {
    getLastExtDataByUserId: async () => overrides.last ?? null,
    addExtData: async (userId: string, gridState: boolean, date: Date) => {
      inserted.push([userId, gridState, date]);
      return "507f1f77bcf86cd799439099";
    },
  };

  const metrics = {
    observePingCheckDuration: () => undefined,
    pingCheckBroadcast: () => undefined,
    pingCheckError: () => undefined,
    jobExecution: () => undefined,
    refreshNotification: () => undefined,
    refreshNotificationError: (reason: string) => refreshErrors.push(reason),
    setRefreshAcknowledgement: (version: number) => acknowledged.push(version),
  };

  const shadow = {
    compare: async (decisions: unknown[]) => {
      compared.push(decisions.length);
      return (
        overrides.comparison ?? {
          compared: true,
          matches: decisions.length,
          mismatches: 0,
        }
      );
    },
  };

  const refresh = {
    request: async (reason: string) => {
      refreshed.push(reason);
      if (overrides.failRefresh) throw new Error("redis down");
      return (
        overrides.refresh ?? {
          published: true,
          version: 7,
          reason: undefined,
        }
      );
    },
  };

  const job = new PingCheckJob(
    config as never,
    lease as never,
    redis as never,
    devices as never,
    extDataRepo as never,
    shadow as never,
    refresh as never,
    metrics as never,
  );

  return {
    job,
    inserted,
    published,
    leaseCalls,
    compared,
    refreshed,
    acknowledged,
    refreshErrors,
  };
}

test("the tick is skipped while the flag is off", async () => {
  // The back-end owns the check in that state; both must not run.
  const { job, inserted, published, leaseCalls } = harness({
    capability: false,
  });

  const result = await job.run(NOW);

  assert.equal(result.skipped, true);
  assert.deepEqual(inserted, []);
  assert.deepEqual(published, []);
  assert.deepEqual(leaseCalls, []);
});

test("a standby replica does not write", async () => {
  const { job, inserted } = harness({
    holder: false,
    acquire: async () => false,
  });

  const result = await job.run(NOW);

  assert.equal(result.skipped, true);
  assert.deepEqual(inserted, []);
});

test("a replica that can acquire the lease runs the tick", async () => {
  const { job, inserted } = harness({
    holder: false,
    acquire: async () => true,
  });

  const result = await job.run(NOW);

  assert.equal(result.skipped, false);
  assert.equal(inserted.length, 1);
});

test("the tick renews its lease and stops renewing when it ends", async () => {
  const { job, leaseCalls } = harness();

  await job.run(NOW);

  assert.deepEqual(leaseCalls, ["startScoped", "stopRenewing"]);
});

test("a skipped tick does not renew a lease it never held", async () => {
  const { job, leaseCalls } = harness({ capability: false });

  await job.run(NOW);

  assert.deepEqual(leaseCalls, []);
});

test("grid-on with no history inserts a row and broadcasts once", async () => {
  const { job, inserted, published, refreshed, acknowledged } = harness();

  const result = await job.run(NOW);

  assert.equal(result.considered, 1);
  assert.equal(result.changed, 1);
  assert.deepEqual(inserted, [[USER, true, NOW]]);
  assert.equal(published.length, 1);
  // Byte-for-byte the payload `EventsService.broadcast_public` writes.
  assert.equal(
    published[0],
    'sse_public:{"type":"ext_data_updated","data":null,"private":false}',
  );
  // The grid change alters `isGridAvailable`, so the snapshot must rebuild.
  assert.deepEqual(refreshed, ["station-change"]);
  assert.deepEqual(acknowledged, [7]);
});

test("an unchanged state inserts nothing and broadcasts nothing", async () => {
  const { job, inserted, published, refreshed } = harness({
    last: extData(true),
  });

  const result = await job.run(NOW);

  assert.equal(result.changed, 0);
  assert.deepEqual(inserted, []);
  assert.deepEqual(published, []);
  // Nothing changed, so there is nothing for Processing to rebuild.
  assert.deepEqual(refreshed, []);
});

test("grid-off after a stored grid-on inserts a false row", async () => {
  const old = new Date(NOW.getTime() - 600_000);
  const { job, inserted, refreshed } = harness({
    devices: [extDevice({ updatedAt: old })],
    last: extData(true),
  });

  const result = await job.run(NOW);

  assert.equal(result.changed, 1);
  assert.deepEqual(inserted, [[USER, false, NOW]]);
  assert.deepEqual(refreshed, ["station-change"]);
});

test("a failed snapshot refresh is recorded without failing the tick", async () => {
  // A rebuild failure must not fail the ping tick: the ExtData row is already
  // written, and the next change (or the reconciliation cron) rebuilds.
  const { job, refreshErrors } = harness({ failRefresh: true });

  const result = await job.run(NOW);

  assert.equal(result.changed, 1);
  assert.deepEqual(refreshErrors, ["station-change"]);
});

test("a standby refresh result is not recorded as an error", async () => {
  // With N replicas every tick would otherwise add N-1 "errors" that are
  // indistinguishable from real failures.
  const { job, refreshErrors, acknowledged } = harness({
    refresh: { published: false, version: 0, reason: "no-lease" },
  });

  await job.run(NOW);

  assert.deepEqual(refreshErrors, []);
  assert.deepEqual(acknowledged, []);
});

test("a device without a user is counted as orphaned and skipped", async () => {
  const { job, inserted } = harness({
    devices: [extDevice({ userId: null, macAddress: "aa:bb:cc:dd:ee:ff" })],
  });

  const result = await job.run(NOW);

  assert.equal(result.orphaned, 1);
  assert.equal(result.considered, 0);
  assert.deepEqual(inserted, []);
});

test("a device with no updated_at is skipped, not fatal to the tick", async () => {
  // One malformed document must not stop the capability for every user: the
  // legacy Python raises on the subtraction and fails the whole tick, so the
  // port drops the device with a warning and keeps evaluating the rest.
  const { job, inserted } = harness({
    devices: [
      extDevice({ updatedAt: null, macAddress: "aa:bb:cc:dd:ee:00" }),
      extDevice({ updatedAt: new Date(NOW.getTime() - 5_000) }),
    ],
  });

  const result = await job.run(NOW);

  assert.equal(result.orphaned, 1);
  assert.equal(result.considered, 1);
  assert.equal(result.changed, 1);
  assert.deepEqual(inserted, [[USER, true, NOW]]);
});

test("a repository failure propagates so the scheduler records the error", async () => {
  const { job } = harness({ failDevices: true });

  await assert.rejects(() => job.run(NOW), /mongo down/);
});

test("shadow mode derives and compares without writing anything", async () => {
  // The 7-day acceptance gate: the legacy back-end must stay the only writer,
  // so a shadow tick may not insert a row or broadcast an event.
  const { job, inserted, published, compared, refreshed } = harness({
    shadowMode: true,
  });

  const result = await job.run(NOW);

  assert.equal(result.shadow, true);
  assert.deepEqual(inserted, []);
  assert.deepEqual(published, []);
  assert.deepEqual(compared, [1]);
  // The back-end owns the rebuild too: a shadow tick must not trigger one.
  assert.deepEqual(refreshed, []);
});

test("shadow mode still reports the derived decisions", async () => {
  const { job } = harness({ shadowMode: true });

  const result = await job.run(NOW);

  assert.equal(result.considered, 1);
  assert.deepEqual(
    result.decisions.map((decision) => [decision.userId, decision.active]),
    [[USER, true]],
  );
});

test("shadow mode off never calls the comparator", async () => {
  const { job, compared } = harness();

  const result = await job.run(NOW);

  assert.equal(result.shadow, false);
  assert.deepEqual(compared, []);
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
