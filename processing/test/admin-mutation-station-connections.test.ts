import assert from "node:assert/strict";
import { test } from "node:test";
import { SecretCipher } from "@svitlo-power/shared-typescript";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Station-connection mutation tests (Phase 6.2b, #218): secrets are stored
 * Fernet-encrypted and redacted in the audit diff; empty secrets on update
 * keep the stored ciphertext; deleting a connection in use answers 409.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };
const CONNECTION_ID = "507f1f77bcf86cd799439013";
const SECRET_KEY = "test-secret-key";
const cipher = new SecretCipher(SECRET_KEY);

function makeService() {
  const auditRows: AuditLogEntry[] = [];
  const store = new Map<string, Record<string, unknown>>([
    [
      CONNECTION_ID,
      {
        id: CONNECTION_ID,
        name: "Deye cloud",
        baseUrl: "https://eu1.deyecloud.com",
        appId: "app-1",
        appSecret: cipher.encrypt("secret-1"),
        email: "admin@example.com",
        password: cipher.encrypt("password-1"),
        syncStationsOnPoll: true,
      },
    ],
  ]);
  let stationsCount = 0;

  const stationConnections = {
    addConnection: async (data: Record<string, unknown>) => {
      store.set(CONNECTION_ID, { id: CONNECTION_ID, ...data });
      return { id: CONNECTION_ID };
    },
    // A copy, as a lean Mongoose read returns: the service diffs against
    // this snapshot, so it must not alias the stored document.
    getConnection: async (id: string) => {
      const found = store.get(id);
      return found ? { ...found } : null;
    },
    saveConnection: async (data: Record<string, unknown>) => {
      store.set(data._id as string, { ...(data as object) });
    },
    deleteConnection: async (id: string) => {
      store.delete(id);
    },
  };

  const stations = {
    countByConnection: async () => stationsCount,
  };

  const service = new AdminMutationService(
    { secretKey: SECRET_KEY } as never,
    {
      append: async (entry: AuditLogEntry) => {
        auditRows.push(entry);
      },
    } as never,
    {} as never,
    stations as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    stationConnections as never,
    {} as never,
    {} as never,
  );

  return {
    service,
    auditRows,
    store,
    setStationsCount: (count: number) => {
      stationsCount = count;
    },
  };
}

const CREATE_BODY = {
  name: "Deye cloud",
  baseUrl: "https://eu1.deyecloud.com",
  appId: "app-1",
  appSecret: "secret-1",
  email: "admin@example.com",
  password: "password-1",
  syncStationsOnPoll: true,
};

test("createStationConnection encrypts secrets and redacts them in the audit diff", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.createStationConnection(
    context,
    CREATE_BODY as never,
  );

  assert.deepEqual(result, { success: true, id: CONNECTION_ID });
  const stored = store.get(CONNECTION_ID);
  assert.equal(cipher.decrypt(stored?.app_secret as string), "secret-1");
  assert.equal(cipher.decrypt(stored?.password as string), "password-1");
  assert.equal(auditRows[0].resource, "station_connection");
  assert.equal(auditRows[0].action, "create");
  const secretChange = auditRows[0].changes.find(
    (change) => change.field === "app_secret",
  );
  assert.deepEqual(secretChange, {
    field: "app_secret",
    prev: "changed",
    next: "changed",
    type: "string",
  });
  const nameChange = auditRows[0].changes.find(
    (change) => change.field === "name",
  );
  assert.deepEqual(nameChange, {
    field: "name",
    prev: null,
    next: "Deye cloud",
    type: "string",
  });
});

test("updateStationConnection keeps stored secrets when the body omits them", async () => {
  const { service, auditRows, store } = makeService();
  const before = { ...store.get(CONNECTION_ID) };

  const result = await service.updateStationConnection(context, CONNECTION_ID, {
    name: "Deye EU",
    baseUrl: "https://eu1.deyecloud.com",
    appId: "app-1",
    email: "admin@example.com",
    syncStationsOnPoll: true,
  } as never);

  assert.deepEqual(result, { success: true, id: CONNECTION_ID });
  const stored = store.get(CONNECTION_ID);
  assert.equal(stored?.name, "Deye EU");
  // Kept secrets are written back unchanged (same ciphertext).
  assert.equal(stored?.app_secret, before.appSecret);
  assert.equal(stored?.password, before.password);
  assert.deepEqual(auditRows[0].changes, [
    { field: "name", prev: "Deye cloud", next: "Deye EU", type: "string" },
  ]);
});

test("updateStationConnection answers 404 for an unknown connection", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.updateStationConnection(
      context,
      "507f1f77bcf86cd799439099",
      CREATE_BODY as never,
    ),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});

test("deleteStationConnection answers 409 while stations use it", async () => {
  const { service, auditRows, setStationsCount } = makeService();
  setStationsCount(2);

  await assert.rejects(
    service.deleteStationConnection(context, CONNECTION_ID),
    (error: { status?: number }) => error.status === 409,
  );
  assert.equal(auditRows.length, 0);
});

test("deleteStationConnection removes the connection and audits the deletion", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.deleteStationConnection(context, CONNECTION_ID);

  assert.deepEqual(result, { success: true, id: CONNECTION_ID });
  assert.equal(store.has(CONNECTION_ID), false);
  assert.equal(auditRows[0].action, "delete");
  const nameChange = auditRows[0].changes.find(
    (change) => change.field === "name",
  );
  assert.deepEqual(nameChange, {
    field: "name",
    prev: "Deye cloud",
    next: null,
    type: "null",
  });
});
