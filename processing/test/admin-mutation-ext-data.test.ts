import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Ext-data mutation tests (Phase 6.2b, #218): admin create/delete with the
 * created/deleted fields audited; unknown users answer 404, invalid
 * receivedAt answers 409, unknown records answer 404 on delete.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };
const USER_ID = "507f1f77bcf86cd799439011";
const DATA_ID = "507f1f77bcf86cd799439012";

function makeService() {
  const auditRows: AuditLogEntry[] = [];
  const store = new Map<string, Record<string, unknown>>([
    [
      DATA_ID,
      {
        id: DATA_ID,
        userId: USER_ID,
        gridState: true,
        receivedAt: new Date("2026-01-01T10:00:00Z"),
      },
    ],
  ]);

  const users = {
    getUserByIdForWrite: async (id: string) =>
      id === USER_ID ? { id: USER_ID } : null,
  };

  const extData = {
    addExtData: async (
      userId: string,
      gridState: boolean,
      receivedAt: Date,
    ) => {
      store.set(DATA_ID, { id: DATA_ID, userId, gridState, receivedAt });
      return DATA_ID;
    },
    getExtDataById: async (id: string) => {
      const found = store.get(id);
      return found ? { ...found } : null;
    },
    delete: async (id: string) => store.delete(id),
  };

  const service = new AdminMutationService(
    {} as never,
    {
      append: async (entry: AuditLogEntry) => {
        auditRows.push(entry);
      },
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    users as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    extData as never,
    {} as never,
    {} as never,
    {} as never,
  );

  return { service, auditRows, store };
}

test("createExtData stores the record and audits the created fields", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.createExtData(context, {
    userId: USER_ID,
    gridState: false,
    receivedAt: "2026-01-02T12:00:00Z",
  } as never);

  assert.deepEqual(result, { id: DATA_ID });
  assert.equal(store.get(DATA_ID)?.gridState, false);
  assert.equal(auditRows[0].resource, "ext_data");
  assert.equal(auditRows[0].action, "create");
  assert.deepEqual(auditRows[0].changes, [
    { field: "user_id", prev: null, next: USER_ID, type: "string" },
    { field: "grid_state", prev: null, next: false, type: "boolean" },
    {
      field: "received_at",
      prev: null,
      next: new Date("2026-01-02T12:00:00Z"),
      type: "date",
    },
  ]);
});

test("createExtData answers 404 for an unknown user", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.createExtData(context, {
      userId: "507f1f77bcf86cd799439099",
      gridState: true,
    } as never),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});

test("createExtData answers 409 for an invalid receivedAt", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.createExtData(context, {
      userId: USER_ID,
      gridState: true,
      receivedAt: "not-a-date",
    } as never),
    (error: { status?: number }) => error.status === 409,
  );
  assert.equal(auditRows.length, 0);
});

test("deleteExtData removes the record and audits the deleted fields", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.deleteExtData(context, DATA_ID);

  assert.deepEqual(result, { success: true, id: DATA_ID });
  assert.equal(store.has(DATA_ID), false);
  assert.equal(auditRows[0].resource, "ext_data");
  assert.equal(auditRows[0].action, "delete");
  assert.deepEqual(auditRows[0].changes, [
    { field: "user_id", prev: USER_ID, next: null, type: "null" },
    { field: "grid_state", prev: true, next: null, type: "null" },
    {
      field: "received_at",
      prev: new Date("2026-01-01T10:00:00Z"),
      next: null,
      type: "null",
    },
  ]);
});

test("deleteExtData answers 404 for an unknown record", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.deleteExtData(context, "507f1f77bcf86cd799439099"),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});
