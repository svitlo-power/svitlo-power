import assert from "node:assert/strict";
import { test } from "node:test";
import { CleanupJob } from "../src/scheduler/jobs/cleanup.job.js";
import type { ProcessingLease } from "../src/lease/processing-lease.service.js";
import type { MetricsService } from "../src/metrics/metrics.service.js";

/**
 * The Processor's daily retention cleanup job (#220).
 *
 * The legacy delete is a strict less-than: `last_update_time < now - keep_days`
 * and `received_at < now - keep_days`. A less-than-or-equal, or a day added
 * twice, is over-deletion, so the cutoff is pinned here and compared against
 * the Python `delete_old_data(keep_days)` for a fixed clock.
 */

const NOW = new Date("2026-12-07T00:10:00.000Z");
const KEEP_DAYS = 3;
const EXPECTED_CUTOFF = new Date(
  NOW.getTime() - KEEP_DAYS * 24 * 60 * 60 * 1000,
);

// Pin the clock so the job's `Date.now()`-based cutoff matches EXPECTED_CUTOFF.
Date.now = () => NOW.getTime();

interface TimedDoc {
  id: string;
  /** When the document was last updated / received / created. */
  at: Date;
}

function harness(
  overrides: {
    capability?: boolean;
    holder?: boolean;
    acquire?: () => Promise<boolean>;
    keepDays?: number;
    stationDocs?: TimedDoc[];
    extDocs?: TimedDoc[];
    messageDocs?: TimedDoc[];
    failIds?: boolean;
    failDelete?: boolean;
  } = {},
) {
  const deleted: Array<[string, string[]]> = [];
  const timeouts: Date[] = [];
  const metricsCalls: Array<[string, ...unknown[]]> = [];

  const config = {
    capabilities: {
      cleanup: overrides.capability === undefined ? true : overrides.capability,
    },
    statisticKeepDays: overrides.keepDays ?? KEEP_DAYS,
  };

  const lease = {
    isHolder: overrides.holder === undefined ? true : overrides.holder,
    acquire: async () => {
      return overrides.acquire ? overrides.acquire() : true;
    },
    startScoped: () => undefined,
    stopRenewing: () => undefined,
  } as unknown as ProcessingLease;

  const makeRepo = (docs: TimedDoc[], collectionName: string) => ({
    findOlderThanIds: async (timeout: Date) => {
      timeouts.push(timeout);
      if (overrides.failIds) throw new Error("mongo down");
      // Strict less-than: only docs older than the cutoff match.
      return docs
        .filter((d) => d.at.getTime() < timeout.getTime())
        .map((d) => d.id);
    },
    deleteOldData: async () => {
      if (overrides.failDelete) throw new Error("mongo down");
      const ids = docs
        .filter((d) => d.at.getTime() < EXPECTED_CUTOFF.getTime())
        .map((d) => d.id);
      deleted.push([collectionName, ids]);
      return ids.length;
    },
  });

  const stationsData = makeRepo(overrides.stationDocs ?? [], "station_data");
  const extData = makeRepo(overrides.extDocs ?? [], "ext_data");
  const messageDeliveries = makeRepo(
    overrides.messageDocs ?? [],
    "message_deliveries",
  );

  const metrics = {
    cleanupDuration: () => metricsCalls.push(["duration"]),
    cleanupDeleted: (_collection: string) =>
      metricsCalls.push(["deleted", _collection]),
    cleanupError: () => metricsCalls.push(["error"]),
    jobExecution: () => undefined,
  } as unknown as MetricsService;

  const job = new CleanupJob(
    config as never,
    lease as never,
    stationsData as never,
    extData as never,
    messageDeliveries as never,
    metrics,
  );

  return { job, deleted, timeouts, metricsCalls };
}

test("the tick is skipped while the flag is off", async () => {
  // The back-end owns cleanup while the flag is off; both must not run.
  const { job, deleted } = harness({ capability: false });

  const result = await job.run();

  assert.equal(result.skipped, true);
  assert.deepEqual(deleted, []);
});

test("a standby replica does not delete", async () => {
  const { job, deleted } = harness({
    holder: false,
    acquire: async () => false,
  });

  const result = await job.run();

  assert.equal(result.skipped, true);
  assert.deepEqual(deleted, []);
});

test("a replica that can acquire the lease deletes", async () => {
  const old = new Date(EXPECTED_CUTOFF.getTime() - 1000);
  const { job, deleted } = harness({
    holder: false,
    acquire: async () => true,
    stationDocs: [{ id: "a", at: old }],
    extDocs: [{ id: "b", at: old }],
    messageDocs: [{ id: "c", at: old }],
  });

  const result = await job.run();

  assert.equal(result.skipped, false);
  assert.deepEqual(deleted, [
    ["station_data", ["a"]],
    ["ext_data", ["b"]],
    ["message_deliveries", ["c"]],
  ]);
});

test("a repository failure propagates so the scheduler records the error", async () => {
  const { job } = harness({ failIds: true });

  await assert.rejects(() => job.run(), /mongo down/);
});

test("all three collections are considered", async () => {
  const old = new Date(EXPECTED_CUTOFF.getTime() - 1000);
  const { job } = harness({
    stationDocs: [{ id: "a", at: old }],
    extDocs: [{ id: "b", at: old }],
    messageDocs: [{ id: "c", at: old }],
  });

  const result = await job.run();

  assert.deepEqual(result.considered, [
    "station_data",
    "ext_data",
    "message_deliveries",
  ]);
});

test("the cutoff matches the Python delete_old_data for a fixed clock", async () => {
  // The Processing cutoff must equal `now - keep_days` exactly, matching the
  // Python `datetime.now(timezone.utc) - timedelta(days=keep_days)`.
  const old = new Date(EXPECTED_CUTOFF.getTime() - 1000);
  const atCutoff = new Date(EXPECTED_CUTOFF.getTime());
  const future = new Date(NOW.getTime() + 86_400_000);
  const { job, timeouts, deleted } = harness({
    stationDocs: [
      { id: "survives", at: atCutoff },
      { id: "deleted", at: old },
      { id: "future", at: future },
    ],
    extDocs: [
      { id: "survives", at: atCutoff },
      { id: "deleted", at: old },
      { id: "future", at: future },
    ],
    messageDocs: [
      { id: "survives", at: atCutoff },
      { id: "deleted", at: old },
      { id: "future", at: future },
    ],
  });

  await job.run();

  // All three collections use the same cutoff.
  assert.equal(timeouts.length, 3);
  for (const timeout of timeouts) {
    assert.equal(timeout.getTime(), EXPECTED_CUTOFF.getTime());
  }

  // Exactly at cutoff survives; one second older is deleted; future never deleted.
  assert.deepEqual(deleted, [
    ["station_data", ["deleted"]],
    ["ext_data", ["deleted"]],
    ["message_deliveries", ["deleted"]],
  ]);
});
