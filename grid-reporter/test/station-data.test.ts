import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientConfig } from "../src/clients/client-config.js";
import {
  getFieldValue,
  isGridStateChanged,
  normalizeNumber,
  normalizeStationData,
} from "../src/polling/station-data.js";

const client = {
  clientId: "c1",
  stationId: 123,
  deye: {
    baseUrl: "http://deye",
    appId: "a",
    appSecret: "s",
    email: "e",
    password: "p",
  },
  pollInterval: null,
  extDataUrl: null,
  extDataToken: null,
} satisfies ClientConfig;

test("normalizeNumber rounds to 3 decimals and tolerates strings/nulls", () => {
  assert.equal(normalizeNumber(123.45678), 123.457);
  assert.equal(normalizeNumber("12.34567"), 12.346);
  assert.equal(normalizeNumber(0), 0);
  assert.equal(normalizeNumber(null), null);
  assert.equal(normalizeNumber(undefined), null);
  assert.equal(normalizeNumber("not-a-number"), null);
});

test("grid power aliases follow the documented precedence", () => {
  assert.equal(
    getFieldValue({ gridPower: 1, grid_power: 2, purchasePower: 3 }, [
      "gridPower",
      "grid_power",
      "purchasePower",
      "purchase_power",
      "wirePower",
      "wire_power",
    ]),
    1,
  );
  assert.equal(
    getFieldValue({ gridPower: null, grid_power: 2, purchasePower: 3 }, [
      "gridPower",
      "grid_power",
      "purchasePower",
      "purchase_power",
      "wirePower",
      "wire_power",
    ]),
    2,
  );
  assert.equal(
    getFieldValue({ wirePower: 5 }, [
      "gridPower",
      "grid_power",
      "purchasePower",
      "purchase_power",
      "wirePower",
      "wire_power",
    ]),
    5,
  );
  assert.equal(
    getFieldValue({}, [
      "gridPower",
      "grid_power",
      "purchasePower",
      "purchase_power",
      "wirePower",
      "wire_power",
    ]),
    null,
  );
});

test("normalizeStationData derives grid_state with the 0.1 threshold", () => {
  const positive = normalizeStationData(client, {
    success: true,
    msg: "success",
    data: { gridPower: 0.11, batterySOC: 98, lastUpdateTime: 1798888886 },
  });
  assert.equal(positive.grid_state, true);
  assert.equal(positive.grid_power, 0.11);
  assert.equal(positive.battery_soc, 98);
  assert.equal(positive.last_update_time, 1798888886);
  assert.equal(positive.status, "ok");
  assert.equal(positive.message, "success");
  assert.equal(positive.client_id, "c1");
  assert.equal(positive.station_id, 123);

  // Strictly greater than 0.1: the boundary itself is "off".
  assert.equal(
    normalizeStationData(client, { data: { gridPower: 0.1 } }).grid_state,
    false,
  );
  // Negative grid power is the absolute value that matters.
  assert.equal(
    normalizeStationData(client, { data: { gridPower: -0.11 } }).grid_state,
    true,
  );
  // Purchased power alias works when gridPower is absent.
  assert.equal(
    normalizeStationData(client, { data: { purchasePower: 150 } }).grid_state,
    true,
  );
});

test("normalizeStationData propagates null grid_state and maps status", () => {
  const missing = normalizeStationData(client, {
    success: true,
    data: { batteryPower: 10.12345 },
  });
  assert.equal(missing.grid_power, null);
  assert.equal(missing.grid_state, null);
  assert.equal(missing.battery_power, 10.123);
  assert.equal(missing.purchase_power, null);

  const failed = normalizeStationData(client, {
    success: false,
    msg: "bad station",
  });
  assert.equal(failed.status, "error");
  assert.equal(failed.message, "bad station");

  // A missing `success` key defaults to ok, matching Python raw.get("success", True).
  assert.equal(normalizeStationData(client, { data: {} }).status, "ok");
});

test("isGridStateChanged posts on first observation and on flips", () => {
  assert.equal(isGridStateChanged(null, { grid_state: false }), true);
  assert.equal(isGridStateChanged(undefined, { grid_state: true }), true);
  assert.equal(
    isGridStateChanged({ grid_state: true }, { grid_state: true }),
    false,
  );
  assert.equal(
    isGridStateChanged({ grid_state: true }, { grid_state: false }),
    true,
  );
});
