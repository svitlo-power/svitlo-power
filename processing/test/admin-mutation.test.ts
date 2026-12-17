import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import {
  createChanges,
  deleteChanges,
  diffChanges,
} from "../src/http/audit-changes.js";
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

/** Builds the service with only the audit log wired; other deps are inert. */
function makeService(audit: unknown) {
  const inert = {};
  return new AdminMutationService(
    inert as never, // config
    audit as never,
    inert as never, // dashboard
    inert as never, // stations
    inert as never, // settings
    inert as never, // bots
    inert as never, // users
    inert as never, // chats
    inert as never, // messages
    inert as never, // pushTopics
    inert as never, // pushDevices
    inert as never, // extData
    inert as never, // stationConnections
    inert as never, // webhook
    inert as never, // preview
  );
}

test("run applies the mutation then audits each affected id", async () => {
  const audit = fakeAuditLog();
  const service = makeService(audit);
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
  assert.deepEqual(audit.rows[0].changes, []);
});

test("run records the field-level diff supplied by changesFor", async () => {
  const audit = fakeAuditLog();
  const service = makeService(audit);

  await service.run(
    context,
    "update",
    "building",
    async () => ({ id: "b1" }),
    ["b1"],
    () => diffChanges({ color: "#fff", order: 1 }, { color: "#000", order: 1 }),
  );

  assert.deepEqual(audit.rows[0].changes, [
    { field: "color", prev: "#fff", next: "#000", type: "string" },
  ]);
});

test("run audits one row per id for bulk mutations", async () => {
  const audit = fakeAuditLog();
  const service = makeService(audit);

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
  const service = makeService(audit);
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
    (error: { status?: number; response?: { audit_failed?: boolean } }) => {
      // A dedicated 503 distinguishes "saved but not audited" from a
      // generic failure, so the proxy/UI can warn against blind retries.
      assert.equal(error.status, 503);
      assert.equal(error.response?.audit_failed, true);
      return true;
    },
  );
  // Mutate-first ordering: the write landed, but the caller sees a failure
  // rather than an acknowledgement without an audit row.
  assert.equal(mutated, true);
});

test("a failed mutation writes no audit row", async () => {
  const audit = fakeAuditLog();
  const service = makeService(audit);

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

test("diffChanges keeps only changed fields, with prev/next and type", () => {
  const changes = diffChanges(
    { name: "Home", order: 1, enabled: true, station: null },
    { name: "Home", order: 2, enabled: true, station: "abc" },
  );

  assert.deepEqual(changes, [
    { field: "order", prev: 1, next: 2, type: "number" },
    { field: "station", prev: null, next: "abc", type: "string" },
  ]);
});

test("diffChanges redacts secret fields to a changed marker", () => {
  const changes = diffChanges(
    { token: "old-token", enabled: true },
    { token: "new-token", enabled: false },
  );

  assert.deepEqual(changes, [
    { field: "token", prev: "changed", next: "changed", type: "string" },
    { field: "enabled", prev: true, next: false, type: "boolean" },
  ]);
  assert.ok(!JSON.stringify(changes).includes("old-token"));
  assert.ok(!JSON.stringify(changes).includes("new-token"));
});

test("diffChanges redacts secrets nested inside object values", () => {
  const changes = diffChanges(
    { value: { token: "old-token", label: "a" } },
    { value: { token: "new-token", label: "b" } },
  );

  assert.deepEqual(changes, [
    {
      field: "value",
      prev: { token: "changed", label: "a" },
      next: { token: "changed", label: "b" },
      type: "object",
    },
  ]);
  assert.ok(!JSON.stringify(changes).includes("old-token"));
  assert.ok(!JSON.stringify(changes).includes("new-token"));
});

test("diffChanges ignores object key order (no phantom diffs)", () => {
  const changes = diffChanges(
    { name: { en: "Home", uk: "Дім" }, tags: ["a", "b"] },
    { name: { uk: "Дім", en: "Home" }, tags: ["a", "b"] },
  );

  assert.deepEqual(changes, []);
});

test("diffChanges skips explicitly-undefined next fields (not written)", () => {
  const changes = diffChanges(
    { name: "Home", order: 1 },
    { name: "Home", order: undefined },
  );

  assert.deepEqual(changes, []);
});

test("createChanges and deleteChanges span every field", () => {
  assert.deepEqual(createChanges({ a: 1, b: "x" }), [
    { field: "a", prev: null, next: 1, type: "number" },
    { field: "b", prev: null, next: "x", type: "string" },
  ]);
  assert.deepEqual(deleteChanges({ a: 1 }), [
    { field: "a", prev: 1, next: null, type: "null" },
  ]);
});

test("auditContextFromRequest defaults to an empty actor and null request id", () => {
  const request = { header: () => undefined } as never;

  assert.deepEqual(auditContextFromRequest(request), {
    actorSub: "",
    requestId: null,
  });
});

test("each mutation requests a dashboard refresh through RefreshCoordinator", async () => {
  const refreshRequests: [string, string][] = [];
  const refresh = {
    request: async (reason: string, requestedBy: string) => {
      refreshRequests.push([reason, requestedBy]);
      return {
        published: true,
        version: 1,
        epoch: 1,
        changed: [],
        parity: 0,
        mismatches: 0,
        coalesced: false,
      };
    },
  } as never;
  const metrics = {
    refreshNotification: () => {},
    setRefreshAcknowledgement: () => {},
    refreshNotificationError: () => {},
  } as never;

  const dashboard = {
    createBuilding: async () => ({ id: "b1" }),
    editBuilding: async () => {},
    deleteBuilding: async () => {},
  };
  const stations = {
    getStationForWrite: async () => ({ id: "s1" }),
    editStation: async () => {},
  };
  const settings = {
    getSetting: async () => ({ key: "dashboard_title", editable: true }),
    setValue: async () => ({}),
    getInt: async () => 0,
    getLocalizableText: async () => ({ en: "Home" }),
    getBoolean: async () => false,
    getValue: async () => null,
    getText: async () => "",
  };
  const extData = { addExtData: async () => "ext-1", delete: async () => true };
  const users = { getUserById: async () => ({ id: "u1" }) };

  const audit = fakeAuditLog();
  const service = new AdminMutationService(
    {} as never, // config
    audit as never,
    dashboard as never,
    stations as never,
    settings as never,
    {} as never, // bots
    users as never,
    {} as never, // chats
    {} as never, // messages
    {} as never, // pushTopics
    {} as never, // pushDevices
    extData as never,
    {} as never, // stationConnections
    {} as never, // webhook
    {} as never, // preview
    refresh,
    metrics,
  );

  await service.createBuilding(
    { actorSub: "admin", requestId: "req-1" } as never,
    {
      name: { en: "Home" },
      color: "#fff",
      enabled: true,
      order: 1,
      stationId: null,
      reportUserIds: [],
    } as never,
  );
  assert.deepEqual(refreshRequests, [
    ["buildings-change", "processing-admin-mutation"],
  ]);

  refreshRequests.length = 0;
  await service.updateStation(
    { actorSub: "admin", requestId: "req-2" } as never,
    "s1",
    {
      enabled: true,
      order: 1,
      batteryCapacity: null,
      alias: null,
      dischargeTargetSoc: null,
      chargeTargetSoc: null,
    } as never,
  );
  assert.deepEqual(refreshRequests, [
    ["station-change", "processing-admin-mutation"],
  ]);

  refreshRequests.length = 0;
  await service.updateSetting(
    { actorSub: "admin", requestId: "req-3" } as never,
    "dashboard_title",
    { en: "New Title" } as never,
  );
  assert.deepEqual(refreshRequests, [
    ["settings-change", "processing-admin-mutation"],
  ]);

  refreshRequests.length = 0;
  await service.updateDashboardConfig(
    { actorSub: "admin", requestId: "req-4" } as never,
    {
      title: "New Title",
      outagesSchedule: {
        enable: false,
        regionId: null,
        dsoId: null,
        queue: null,
      },
    } as never,
  );
  assert.deepEqual(refreshRequests, [
    ["config-change", "processing-admin-mutation"],
  ]);

  refreshRequests.length = 0;
  await service.createExtData(
    { actorSub: "admin", requestId: "req-5" } as never,
    { userId: "u1", gridState: true, receivedAt: new Date() } as never,
  );
  assert.deepEqual(refreshRequests, [
    ["station-change", "processing-admin-mutation"],
  ]);
});
