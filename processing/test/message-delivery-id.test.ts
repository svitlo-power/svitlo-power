import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DELIVERY_ID_LENGTH,
  computeDeliveryId,
  paramsJson,
  scheduledAtIso,
} from "../src/messages/delivery/delivery-id.js";

/**
 * Parity with `back-end/app/utils/delivery_id.py`.
 *
 * The back-end computes the id for the messages it hands over and the Processor
 * computes it for the ones it renders itself, so a drift would make one tick
 * look like two deliveries. The expected values below are produced by the
 * Python implementation; changing them means the two sides disagree.
 */

const TICK = new Date("2026-12-04T19:00:00.000Z");

test("the tick renders the way Python's isoformat does", () => {
  assert.equal(scheduledAtIso(TICK), "2026-12-04T19:00:00+00:00");
});

test("params serialise with sorted keys and no spaces", () => {
  assert.equal(paramsJson({ b: 2, a: 1 }), '{"a":1,"b":2}');
  assert.equal(paramsJson(), "{}");
});

test("the id matches the Python implementation", () => {
  assert.equal(
    computeDeliveryId("507f1f77bcf86cd799439099", "42", TICK),
    "6b0035806dd07e20",
  );
  assert.equal(
    computeDeliveryId("t", "42", TICK, { a: 1, b: 2 }),
    "092b9fdbcbce2a6c",
  );
});

test("the id is a 16-char hex prefix", () => {
  const id = computeDeliveryId("t", "42", TICK);
  assert.equal(id.length, DELIVERY_ID_LENGTH);
  assert.ok(/^[0-9a-f]+$/.test(id));
});

test("the same instant in another offset is the same tick", () => {
  const otherOffset = new Date("2026-12-04T21:00:00.000+02:00");
  assert.equal(
    computeDeliveryId("t", "42", otherOffset),
    computeDeliveryId("t", "42", TICK),
  );
});

test("microseconds do not create a second tick", () => {
  const later = new Date("2026-12-04T19:00:00.987Z");
  assert.equal(
    computeDeliveryId("t", "42", later),
    computeDeliveryId("t", "42", TICK),
  );
});

test("the separator prevents field collisions", () => {
  // Plain concatenation would let `("ab", "c")` and `("a", "bc")` hash
  // identically, so two different messages could share one record and one
  // would be silently dropped as a duplicate.
  assert.notEqual(
    computeDeliveryId("ab", "c", TICK),
    computeDeliveryId("a", "bc", TICK),
  );
});

test("param order does not change the id", () => {
  assert.equal(
    computeDeliveryId("t", "42", TICK, { a: 1, b: 2 }),
    computeDeliveryId("t", "42", TICK, { b: 2, a: 1 }),
  );
});

test("a different tick or recipient hashes differently", () => {
  const later = new Date("2026-12-04T19:05:00.000Z");
  assert.notEqual(
    computeDeliveryId("t", "42", later),
    computeDeliveryId("t", "42", TICK),
  );
  assert.notEqual(
    computeDeliveryId("t", "43", TICK),
    computeDeliveryId("t", "42", TICK),
  );
});
