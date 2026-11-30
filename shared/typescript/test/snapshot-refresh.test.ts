import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INVALIDATION_CHANNEL,
  SNAPSHOT_REFRESH_CHANNEL,
  SNAPSHOT_REFRESH_REASONS,
  parseSnapshotRefreshNotification,
} from "../src/index.js";

test("the refresh channel is versioned and separate from the invalidation channel", () => {
  assert.equal(
    SNAPSHOT_REFRESH_CHANNEL,
    "processing:triggers:snapshot-refresh",
  );
  // Overloading the BFF-facing read path would make a rebuild trigger look
  // like a snapshot publication to every consumer.
  assert.notEqual(SNAPSHOT_REFRESH_CHANNEL, INVALIDATION_CHANNEL);
});

test("the documented reasons are all accepted by the trigger endpoint", () => {
  assert.deepEqual(
    [...SNAPSHOT_REFRESH_REASONS],
    [
      "config-change",
      "settings-change",
      "buildings-change",
      "station-change",
      "outages-change",
      "cache-miss",
    ],
  );
});

test("a well-formed hint is parsed", () => {
  assert.deepEqual(
    parseSnapshotRefreshNotification(
      JSON.stringify({
        reason: "buildings-change",
        source: "back-end",
      }),
    ),
    {
      reason: "buildings-change",
      source: "back-end",
    },
  );
});

test("a payload without a reason or source is dropped", () => {
  // The payload is a hint, never state: anything unusable must be discarded
  // rather than guessed at.
  for (const raw of [
    "not json",
    "null",
    "[]",
    JSON.stringify({ source: "back-end" }),
    JSON.stringify({ reason: "manual" }),
    JSON.stringify({ reason: "", source: "back-end" }),
    JSON.stringify({ reason: "manual", source: "" }),
  ]) {
    assert.equal(parseSnapshotRefreshNotification(raw), null, raw);
  }
});

test("an unknown reason is folded into other to bound metric cardinality", () => {
  // `reason` becomes a metric label, so an arbitrary string from anything that
  // can PUBLISH to the channel would create an unbounded series.
  assert.deepEqual(
    parseSnapshotRefreshNotification(
      JSON.stringify({ reason: "typo-reason", source: "back-end" }),
    ),
    {
      reason: "other",
      source: "back-end",
    },
  );
});

test("an over-long source is truncated instead of passed through", () => {
  // `source` reaches the refresh-request log on every message, so an
  // attacker-controlled string must be bounded even though it is not a label.
  const parsed = parseSnapshotRefreshNotification(
    JSON.stringify({ reason: "station-change", source: "x".repeat(500) }),
  );
  assert.equal(parsed?.source.length, 128);
});

test("settings-change survives parsing as its own reason", () => {
  // An admin editing a raw setting must stay distinguishable from one saving
  // the dashboard config form; folding it into `other` would lose that.
  assert.deepEqual(
    parseSnapshotRefreshNotification(
      JSON.stringify({ reason: "settings-change", source: "back-end" }),
    ),
    {
      reason: "settings-change",
      source: "back-end",
    },
  );
});
