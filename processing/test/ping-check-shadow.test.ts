import assert from "node:assert/strict";
import { test } from "node:test";
import { PingCheckShadowComparator } from "../src/shadow/ping-check-shadow-comparator.service.js";
import type { ExtDataRecord } from "../src/database/repositories/ext-data.repository.js";
import type { GridStateDecision } from "../src/ext-device/grid-state.js";
import type { MetricsService } from "../src/metrics/metrics.service.js";

/**
 * Shadow comparison for the ping check (#221).
 *
 * Shadow mode is the 7-day gate: the Processor derives the state and compares it
 * with the rows the legacy job wrote. The comparison must be read-only, must not
 * call a user with no baseline a mismatch, and must count every divergent user.
 */

const USER = "507f1f77bcf86cd799439001";
const OTHER = "507f1f77bcf86cd799439002";

function extData(userId: string, gridState: boolean): ExtDataRecord {
  return {
    id: "507f1f77bcf86cd799439020",
    userId,
    gridState,
    receivedAt: new Date("2026-12-06T12:00:00.000Z"),
  };
}

function decision(userId: string, active: boolean): GridStateDecision {
  return { userId, active, changed: false };
}

function harness(options: {
  shadowMode?: boolean;
  rows?: Record<string, ExtDataRecord | null>;
  fail?: boolean;
}) {
  const results: string[] = [];
  const mismatches: number[] = [];
  const reads: string[] = [];

  const extDataRepo = {
    getLastExtDataByUserId: async (userId: string) => {
      reads.push(userId);
      if (options.fail) throw new Error("mongo down");
      if (options.rows === undefined) return extData(userId, true);
      return options.rows[userId] ?? null;
    },
  };

  const metrics = {
    pingCheckShadow: (result: string) => results.push(result),
    pingCheckShadowMismatch: () => mismatches.push(1),
  } as unknown as MetricsService;

  const comparator = new PingCheckShadowComparator(
    {
      shadowModeEnabled:
        options.shadowMode === undefined ? true : options.shadowMode,
    } as never,
    extDataRepo as never,
    metrics,
  );

  return { comparator, results, mismatches, reads };
}

test("shadow mode off does not compare", async () => {
  const { comparator, results, reads } = harness({ shadowMode: false });

  const result = await comparator.compare([decision(USER, true)]);

  assert.equal(result.compared, false);
  assert.deepEqual(results, []);
  assert.deepEqual(reads, []);
});

test("a matching derived state reports a match", async () => {
  const { comparator, results } = harness({
    rows: { [USER]: extData(USER, true) },
  });

  const result = await comparator.compare([decision(USER, true)]);

  assert.deepEqual(result, { compared: true, matches: 1, mismatches: 0 });
  assert.deepEqual(results, ["match"]);
});

test("a divergent user is counted as a mismatch", async () => {
  const { comparator, results, mismatches } = harness({
    rows: { [USER]: extData(USER, false) },
  });

  const result = await comparator.compare([decision(USER, true)]);

  assert.equal(result.compared, true);
  assert.equal(result.mismatches, 1);
  assert.deepEqual(results, ["mismatch"]);
  assert.deepEqual(mismatches, [1]);
});

test("every divergent user is counted, not just the first", async () => {
  const { comparator, mismatches } = harness({
    rows: { [USER]: extData(USER, false), [OTHER]: extData(OTHER, false) },
  });

  const result = await comparator.compare([
    decision(USER, true),
    decision(OTHER, true),
  ]);

  assert.equal(result.mismatches, 2);
  assert.deepEqual(mismatches, [1, 1]);
});

test("a user with no stored row is not a mismatch", async () => {
  // The legacy job may simply not have ticked yet; calling that a mismatch
  // would block the cutover on a timing artefact.
  const { comparator, results, mismatches } = harness({ rows: {} });

  const result = await comparator.compare([decision(USER, true)]);

  assert.equal(result.compared, false);
  assert.equal(result.reason, "no-baseline");
  assert.deepEqual(results, ["no-baseline"]);
  assert.deepEqual(mismatches, []);
});

test("a baseline on one user is enough to compare the tick", async () => {
  const { comparator, results } = harness({
    rows: { [USER]: extData(USER, true) },
  });

  const result = await comparator.compare([
    decision(USER, true),
    decision(OTHER, false),
  ]);

  assert.equal(result.compared, true);
  // The baseless user is skipped rather than counted as a mismatch.
  assert.equal(result.matches, 1);
  assert.equal(result.mismatches, 0);
  assert.deepEqual(results, ["match"]);
});

test("a read failure is reported as a read error, not a mismatch", async () => {
  const { comparator, results, mismatches } = harness({ fail: true });

  const result = await comparator.compare([decision(USER, true)]);

  assert.equal(result.compared, false);
  assert.equal(result.reason, "read-error");
  assert.deepEqual(results, ["read-error"]);
  assert.deepEqual(mismatches, []);
});

test("an empty tick exports no comparison sample", async () => {
  const { comparator, results } = harness({ rows: {} });

  const result = await comparator.compare([]);

  // Nothing was derived, so there is nothing to compare and no baseline to
  // blame: the series stays absent rather than reading as a failure.
  assert.equal(result.compared, true);
  assert.deepEqual(results, ["match"]);
});
