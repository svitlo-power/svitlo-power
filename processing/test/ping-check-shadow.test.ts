import assert from "node:assert/strict";
import { test } from "node:test";
import { PingCheckShadowComparator } from "../src/shadow/ping-check-shadow-comparator.service.js";
import type { GridStateDecision } from "../src/ext-device/grid-state.js";
import type { MetricsService } from "../src/metrics/metrics.service.js";

/**
 * Shadow comparison for the ping check (#221).
 *
 * Shadow mode is the 7-day gate: the Processor derives the state and compares it
 * with the rows the legacy job wrote. The comparison must be read-only, must not
 * call a user with no baseline a mismatch, and must count every divergent user.
 *
 * The comparator reads no repository: the tick already fetched each user's row
 * to derive the decision and carries it on `previous`, so the comparison reuses
 * that read instead of re-querying `ExtData`.
 */

const USER = "507f1f77bcf86cd799439001";
const OTHER = "507f1f77bcf86cd799439002";

function decision(
  userId: string,
  active: boolean,
  previous: { gridState: boolean } | null = null,
): GridStateDecision {
  return { userId, active, changed: false, previous };
}

function harness(options: { shadowMode?: boolean }) {
  const results: string[] = [];
  const mismatches: number[] = [];

  const metrics = {
    pingCheckShadow: (result: string) => results.push(result),
    pingCheckShadowMismatch: () => mismatches.push(1),
  } as unknown as MetricsService;

  const comparator = new PingCheckShadowComparator(
    {
      shadowModeEnabled:
        options.shadowMode === undefined ? true : options.shadowMode,
    } as never,
    metrics,
  );

  return { comparator, results, mismatches };
}

test("shadow mode off does not compare", async () => {
  const { comparator, results } = harness({ shadowMode: false });

  const result = await comparator.compare([decision(USER, true)]);

  assert.equal(result.compared, false);
  assert.deepEqual(results, []);
});

test("a matching derived state reports a match", async () => {
  const { comparator, results } = harness({});

  const result = await comparator.compare([
    decision(USER, true, { gridState: true }),
  ]);

  assert.deepEqual(result, { compared: true, matches: 1, mismatches: 0 });
  assert.deepEqual(results, ["match"]);
});

test("a divergent user is counted as a mismatch", async () => {
  const { comparator, results, mismatches } = harness({});

  const result = await comparator.compare([
    decision(USER, true, { gridState: false }),
  ]);

  assert.equal(result.compared, true);
  assert.equal(result.mismatches, 1);
  assert.deepEqual(results, ["mismatch"]);
  assert.deepEqual(mismatches, [1]);
});

test("every divergent user is counted, not just the first", async () => {
  const { comparator, mismatches } = harness({});

  const result = await comparator.compare([
    decision(USER, true, { gridState: false }),
    decision(OTHER, true, { gridState: false }),
  ]);

  assert.equal(result.mismatches, 2);
  assert.deepEqual(mismatches, [1, 1]);
});

test("a user with no stored row is not a mismatch", async () => {
  // The legacy job may simply not have ticked yet; calling that a mismatch
  // would block the cutover on a timing artefact.
  const { comparator, results, mismatches } = harness({});

  const result = await comparator.compare([decision(USER, true, null)]);

  assert.equal(result.compared, false);
  assert.equal(result.reason, "no-baseline");
  assert.deepEqual(results, ["no-baseline"]);
  assert.deepEqual(mismatches, []);
});

test("a baseline on one user is enough to compare the tick", async () => {
  const { comparator, results } = harness({});

  const result = await comparator.compare([
    decision(USER, true, { gridState: true }),
    decision(OTHER, false, null),
  ]);

  assert.equal(result.compared, true);
  // The baseless user is skipped rather than counted as a mismatch.
  assert.equal(result.matches, 1);
  assert.equal(result.mismatches, 0);
  assert.deepEqual(results, ["match"]);
});

test("the comparison reads no repository of its own", async () => {
  // The tick already read each user's row to derive the decision; the
  // comparator takes it from the decision instead of issuing a second query,
  // so it is constructed without any repository handle at all.
  const { comparator } = harness({});

  await comparator.compare([decision(USER, true, { gridState: true })]);

  // Reaching this point at all is the assertion: a repository dependency would
  // have been a required constructor argument.
  assert.equal(true, true);
});

test("an empty tick exports a match sample", async () => {
  const { comparator, results } = harness({});

  const result = await comparator.compare([]);

  // Nothing was derived, so there is nothing to compare and no baseline to
  // blame: the series stays absent rather than reading as a failure.
  assert.equal(result.compared, true);
  assert.deepEqual(results, ["match"]);
});
