import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTIVE_WINDOW_SECONDS,
  checkPings,
  deriveActive,
  groupDevicesByUser,
  normaliseUpdatedAt,
  updateGridState,
  type GridStateWriter,
  type PingDevice,
} from "../src/ext-device/grid-state.js";

/**
 * Parity tests for the ported `ExtDeviceService.check_pings`.
 *
 * Each case mirrors one in `back-end/tests/app/services/ext_device/
 * test_service.py`, so a divergence between the two implementations fails here
 * rather than showing up as a shadow mismatch during the 7-day validation.
 */

const NOW = new Date("2026-12-06T12:00:00.000Z");
const USER = "507f1f77bcf86cd799439001";
const OTHER = "507f1f77bcf86cd799439002";

function device(overrides: Partial<PingDevice> = {}): PingDevice {
  return {
    macAddress: "00:11:22:33:44:55",
    updatedAt: new Date(NOW.getTime() - 5_000),
    userId: USER,
    ...overrides,
  };
}

/** Records every write and broadcast the tick performs. */
function writer(last: boolean | null = null) {
  const rows: Array<{ userId: string; gridState: boolean; date: Date }> = [];
  let broadcasts = 0;
  const grid: GridStateWriter = {
    getLastGridState: async () => (last === null ? null : { gridState: last }),
    addGridState: async (userId, gridState, date) => {
      rows.push({ userId, gridState, date });
    },
    broadcastGridStateChanged: async () => {
      broadcasts += 1;
    },
  };
  return { grid, rows, broadcasts: () => broadcasts };
}

test("the active window is 120 seconds, as in the legacy service", () => {
  assert.equal(ACTIVE_WINDOW_SECONDS, 120);
});

test("a naive updated_at is read as UTC", () => {
  // `new Date("2026-12-06T12:00:00")` is parsed as local time; the normaliser
  // has to keep the instant rather than shifting it by the host offset.
  const naive = new Date("2026-12-06T12:00:00");
  assert.equal(normaliseUpdatedAt(naive).getTime(), naive.getTime());
});

test("devices without a user are dropped with a warning", () => {
  const { grouped, warnings } = groupDevicesByUser([
    device(),
    device({ macAddress: "aa:bb:cc:dd:ee:ff", userId: null }),
  ]);

  assert.deepEqual([...grouped.keys()], [USER]);
  assert.deepEqual(warnings, ["Device aa:bb:cc:dd:ee:ff has no user"]);
});

test("any device reporting inside the window means grid-on", () => {
  const devices = [
    device({ updatedAt: new Date(NOW.getTime() - 119_000) }),
    device({ updatedAt: new Date(NOW.getTime() - 10_000) }),
  ];
  assert.equal(deriveActive(devices, NOW), true);
});

test("a device that reported exactly 120s ago is offline", () => {
  // The legacy comparison is a strict `< 120`.
  const devices = [device({ updatedAt: new Date(NOW.getTime() - 120_000) })];
  assert.equal(deriveActive(devices, NOW), false);
});

test("grid-on with no history writes a row and broadcasts", async () => {
  const { grid, rows, broadcasts } = writer(null);

  const changed = await updateGridState(USER, true, NOW, grid);

  assert.equal(changed, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].gridState, true);
  assert.equal(broadcasts(), 1);
});

test("grid-on after a stored offline writes a row and broadcasts", async () => {
  const { grid, rows, broadcasts } = writer(false);

  assert.equal(await updateGridState(USER, true, NOW, grid), true);
  assert.equal(rows[0].gridState, true);
  assert.equal(broadcasts(), 1);
});

test("grid-off after a stored grid-on writes a row and broadcasts", async () => {
  const { grid, rows, broadcasts } = writer(true);

  assert.equal(await updateGridState(USER, false, NOW, grid), true);
  assert.equal(rows[0].gridState, false);
  assert.equal(broadcasts(), 1);
});

test("an unchanged state writes nothing and broadcasts nothing", async () => {
  const on = writer(true);
  assert.equal(await updateGridState(USER, true, NOW, on.grid), false);
  assert.equal(on.rows.length, 0);
  assert.equal(on.broadcasts(), 0);

  const off = writer(false);
  assert.equal(await updateGridState(USER, false, NOW, off.grid), false);
  assert.equal(off.rows.length, 0);
  assert.equal(off.broadcasts(), 0);
});

test("grid-off with no history writes nothing", async () => {
  // The legacy `else` branch requires a stored `grid_state == True`.
  const { grid, rows, broadcasts } = writer(null);

  assert.equal(await updateGridState(USER, false, NOW, grid), false);
  assert.equal(rows.length, 0);
  assert.equal(broadcasts(), 0);
});

test("the tick evaluates each user once and reports the decisions", async () => {
  const { grid, rows } = writer(null);

  const decisions = await checkPings(
    [
      device(),
      device({ macAddress: "00:11:22:33:44:66" }),
      device({ userId: OTHER, updatedAt: new Date(NOW.getTime() - 600_000) }),
      device({ macAddress: "aa:bb:cc:dd:ee:ff", userId: null }),
    ],
    grid,
    NOW,
  );

  assert.equal(decisions.length, 2);
  assert.deepEqual(
    decisions.map((decision) => [decision.userId, decision.active]),
    [
      [USER, true],
      [OTHER, false],
    ],
  );
  // Only the grid-on user has no history to compare against; the offline one
  // has no stored row either, so nothing is written for it.
  assert.equal(rows.length, 1);
  assert.equal(rows[0].userId, USER);
});

test("the tick logs one warning per ownerless device", async () => {
  const { grid } = writer(null);
  const logged: string[] = [];

  await checkPings(
    [device({ userId: null, macAddress: "aa:bb:cc:dd:ee:ff" })],
    grid,
    NOW,
    (message) => logged.push(message),
  );

  assert.deepEqual(logged, ["Device aa:bb:cc:dd:ee:ff has no user"]);
});

test("a device with no updated_at is dropped, not fatal to the tick", async () => {
  // The legacy Python subtracts `None` and raises, killing the whole tick for
  // every user. The port drops the device with a warning and keeps evaluating
  // the rest, so one malformed document cannot stop the capability.
  const { grid, rows } = writer(null);
  const logged: string[] = [];

  const decisions = await checkPings(
    [device({ updatedAt: null, macAddress: "aa:bb:cc:dd:ee:00" }), device()],
    grid,
    NOW,
    (message) => logged.push(message),
  );

  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].userId, USER);
  assert.equal(decisions[0].active, true);
  assert.equal(rows.length, 1);
  assert.deepEqual(logged, [
    "Device aa:bb:cc:dd:ee:00 has no usable updated_at",
  ]);
});

test("an invalid updated_at is dropped the same way", async () => {
  const { grid } = writer(null);
  const logged: string[] = [];

  const decisions = await checkPings(
    [device({ updatedAt: new Date("not-a-date") })],
    grid,
    NOW,
    (message) => logged.push(message),
  );

  assert.equal(decisions.length, 0);
  assert.deepEqual(logged, [
    "Device 00:11:22:33:44:55 has no usable updated_at",
  ]);
});
