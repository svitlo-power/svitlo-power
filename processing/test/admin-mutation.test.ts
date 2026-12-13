import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import { auditContextFromRequest } from "../src/http/audit-context.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Phase 6.2b audit foundation tests (#218).
 *
 * The contract under test: a mutation is applied, then one audit row per
 * affected id is appended, then the result is returned. A failed audit write
 * fails the request — the mutation must never be acknowledged unaudited.
 */

function fakeAuditLog(fail = false) {
  const rows: AuditLogEntry[] = [];
  return {
    rows,
    append: async (entry: AuditLogEntry) => {
      if (fail) throw new Error("mongo unavailable");
      rows.push(entry);
    },
  };
}

const context = { actorSub: "admin@example.com", requestId: "req-1" };

test("run applies the mutation then audits each affected id", async () => {
  const audit = fakeAuditLog();
  const service = new AdminMutationService(audit as never);
  const order: string[] = [];

  const result = await service.run(
    context,
    "update",
    "building",
    async () => {
      order.push("mutate");
      return { id: "b1" };
    },
    (r) => [r.id],
  );

  assert.deepEqual(result, { id: "b1" });
  assert.deepEqual(order, ["mutate"]);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].actorSub, "admin@example.com");
  assert.equal(audit.rows[0].action, "update");
  assert.equal(audit.rows[0].resource, "building");
  assert.equal(audit.rows[0].resourceId, "b1");
  assert.equal(audit.rows[0].requestId, "req-1");
  assert.ok(audit.rows[0].timestamp instanceof Date);
});

test("run audits one row per id for bulk mutations", async () => {
  const audit = fakeAuditLog();
  const service = new AdminMutationService(audit as never);

  await service.run(
    context,
    "update",
    "setting",
    async () => ({ a: true, b: true }),
    ["a", "b"],
  );

  assert.deepEqual(
    audit.rows.map((row) => row.resourceId),
    ["a", "b"],
  );
});

test("a failed audit write fails the request after the mutation", async () => {
  const audit = fakeAuditLog(true);
  const service = new AdminMutationService(audit as never);
  let mutated = false;

  await assert.rejects(
    service.run(
      context,
      "create",
      "building",
      async () => {
        mutated = true;
        return { id: "b1" };
      },
      (r) => [r.id],
    ),
    /mongo unavailable/,
  );
  // Mutate-first ordering: the write landed, but the caller sees a failure
  // rather than an acknowledgement without an audit row.
  assert.equal(mutated, true);
});

test("a failed mutation writes no audit row", async () => {
  const audit = fakeAuditLog();
  const service = new AdminMutationService(audit as never);

  await assert.rejects(
    service.run(
      context,
      "update",
      "building",
      async () => {
        throw new Error("not found");
      },
      ["b1"],
    ),
    /not found/,
  );
  assert.equal(audit.rows.length, 0);
});

test("auditContextFromRequest reads the forwarded headers", () => {
  const request = {
    header: (name: string) =>
      name === "x-actor-sub"
        ? "admin@example.com"
        : name === "x-request-id"
          ? "req-9"
          : undefined,
  } as never;

  assert.deepEqual(auditContextFromRequest(request), {
    actorSub: "admin@example.com",
    requestId: "req-9",
  });
});

test("auditContextFromRequest defaults to an empty actor and null request id", () => {
  const request = { header: () => undefined } as never;

  assert.deepEqual(auditContextFromRequest(request), {
    actorSub: "",
    requestId: null,
  });
});
