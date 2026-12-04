import assert from "node:assert/strict";
import { test } from "node:test";
import { formatInTimeZone, toIsoInTimeZone } from "../src/utils/messageTime.js";

/**
 * The message timezone is the contract the Python generator set with
 * `datetime.astimezone(self._message_timezone)`: a template formats `now`,
 * `last_sent_time` and `last_update_time` in local time, not UTC. These cases
 * pin the offset rendering, including the DST boundary and the UTC fallback for
 * an unknown zone.
 */

test("renders a UTC instant in the message timezone with its offset", () => {
  const instant = new Date("2026-01-01T12:00:00Z");

  // Kyiv is UTC+02:00 in January.
  assert.equal(
    toIsoInTimeZone(instant, "Europe/Kyiv"),
    "2026-01-01T14:00:00.000+02:00",
  );
});

test("renders the offset in effect at the given instant (DST)", () => {
  const instant = new Date("2026-07-01T12:00:00Z");

  // Kyiv is UTC+03:00 in July.
  assert.equal(
    toIsoInTimeZone(instant, "Europe/Kyiv"),
    "2026-07-01T15:00:00.000+03:00",
  );
});

test("renders UTC with a +00:00 offset", () => {
  const instant = new Date("2026-12-03T18:47:10Z");

  assert.equal(
    toIsoInTimeZone(instant, "UTC"),
    "2026-12-03T18:47:10.000+00:00",
  );
});

test("an unknown timezone falls back to UTC rather than throwing", () => {
  const instant = new Date("2026-01-01T00:00:00Z");

  assert.equal(
    toIsoInTimeZone(instant, "Not/AZone"),
    "2026-01-01T00:00:00.000+00:00",
  );
});

test("formatInTimeZone preserves null", () => {
  assert.equal(formatInTimeZone(null, "Europe/Kyiv"), null);
});

test("formatInTimeZone renders a value with its offset", () => {
  const instant = new Date("2026-01-01T12:00:00Z");

  assert.equal(
    formatInTimeZone(instant, "Europe/Kyiv"),
    "2026-01-01T14:00:00.000+02:00",
  );
});
