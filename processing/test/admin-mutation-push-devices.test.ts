import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Push-device admin-delete tests (Phase 6.2b, #218): the device is removed
 * and its fields audited with the FCM token redacted; unknown ids answer 404.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };
const DEVICE_ID = "507f1f77bcf86cd799439014";

function makeService() {
  const auditRows: AuditLogEntry[] = [];
  const store = new Map<string, Record<string, unknown>>([
    [
      DEVICE_ID,
      {
        id: DEVICE_ID,
        token: "fcm-token-123",
        platform: "android",
        language: "uk",
        enabled: true,
        disabledTopics: ["outages"],
        buildingIds: [],
        appVersion: "1.2.3",
      },
    ],
  ]);

  const pushDevices = {
    // A copy, as a lean Mongoose read returns: the service diffs against
    // this snapshot, so it must not alias the stored document.
    getDeviceById: async (id: string) => {
      const found = store.get(id);
      return found ? { ...found } : null;
    },
    deleteDeviceById: async (id: string) => store.delete(id),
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
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    pushDevices as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  return { service, auditRows, store };
}

test("deletePushDevice removes the device and redacts the token in the audit diff", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.deletePushDevice(context, DEVICE_ID);

  assert.deepEqual(result, { success: true, id: DEVICE_ID });
  assert.equal(store.has(DEVICE_ID), false);
  assert.equal(auditRows[0].resource, "push_device");
  assert.equal(auditRows[0].action, "delete");
  const tokenChange = auditRows[0].changes.find(
    (change) => change.field === "token",
  );
  assert.deepEqual(tokenChange, {
    field: "token",
    prev: "changed",
    next: "changed",
    type: "string",
  });
  const platformChange = auditRows[0].changes.find(
    (change) => change.field === "platform",
  );
  assert.deepEqual(platformChange, {
    field: "platform",
    prev: "android",
    next: null,
    type: "null",
  });
});

test("deletePushDevice answers 404 for an unknown device", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.deletePushDevice(context, "507f1f77bcf86cd799439099"),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});
