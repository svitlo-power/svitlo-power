import assert from "node:assert/strict";
import { test } from "node:test";
import {
  leaseKeyFor,
  leaseProvider,
  snapshotLeaseScope,
} from "../src/lease/lease.module.js";
import { MESSAGE_DELIVERY_LEASE } from "../src/tokens.js";
import {
  LEASE_KEY,
  MESSAGE_DELIVERY_LEASE_KEY,
  SHADOW_LEASE_KEY,
} from "../src/shared.js";

test("shadow mode leases the shadow key", () => {
  assert.equal(leaseKeyFor(false), SHADOW_LEASE_KEY);
});

test("the cutover leases the production key the write script fences on", () => {
  // Holding the shadow lease while writing production keys would make every
  // publish fail with `lease-lost` even though `lease_held` reports 1.
  assert.equal(leaseKeyFor(true), LEASE_KEY);
  assert.notEqual(LEASE_KEY, SHADOW_LEASE_KEY);
});

test("the snapshot scope follows the publish flag", () => {
  assert.equal(snapshotLeaseScope(false), "Shadow");
  assert.equal(snapshotLeaseScope(true), "Snapshot");
});

test("message delivery fences its own key, not the snapshot one", () => {
  // Sharing the snapshot fence would let a slow Telegram call block snapshot
  // builds, and a snapshot rebuild delay delivery (#227).
  assert.notEqual(MESSAGE_DELIVERY_LEASE_KEY, LEASE_KEY);
  assert.notEqual(MESSAGE_DELIVERY_LEASE_KEY, SHADOW_LEASE_KEY);

  const provider = leaseProvider(
    MESSAGE_DELIVERY_LEASE,
    MESSAGE_DELIVERY_LEASE_KEY,
    "MessageDelivery",
  );
  const lease = provider.useFactory(
    {} as never,
    { leaseTtlSeconds: 30, leaseRenewIntervalSeconds: 10 } as never,
    {
      leaseAcquisition: () => undefined,
      leaseLoss: () => undefined,
      setMessageDeliveryLeaseHeld: () => undefined,
      setShadowLeaseHeld: () => undefined,
    } as never,
  );

  // The label is what the log line and the held gauge are named after: a
  // delivery lease reported as a snapshot lease would send an operator to the
  // wrong Redis key.
  assert.equal(
    (lease as unknown as { options: { key: string; label: string } }).options
      .key,
    MESSAGE_DELIVERY_LEASE_KEY,
  );
  assert.equal(
    (lease as unknown as { options: { label: string } }).options.label,
    "MessageDelivery",
  );
});
