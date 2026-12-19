import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

const USER_ID = "507f1f77bcf86cd799439011";
const context = { actorSub: "admin@example.com", requestId: "req-1" };

function makeService() {
  const calls: string[] = [];
  const auditRows: AuditLogEntry[] = [];
  const identityCreateBodies: Record<string, unknown>[] = [];
  const users = new Map<string, Record<string, unknown>>();
  const identity = {
    get: async (path: string) => {
      calls.push(`GET ${path}`);
      const id = path.split("/").pop()!;
      return users.get(id) ?? null;
    },
    post: async (path: string, body: Record<string, unknown>) => {
      calls.push(`POST ${path}`);
      if (path === "/internal/v1/users") {
        identityCreateBodies.push(body);
        users.set(USER_ID, {
          id: USER_ID,
          name: body.name,
          isActive: body.isActive,
          isReporter: body.isReporter,
          hasApiKey: false,
          reportMode: body.reportMode,
        });
        return { id: USER_ID, resetToken: "one-time-reset-token" };
      }
      const user = users.get(USER_ID)!;
      user.hasApiKey = true;
      return { token: "reporter-token" };
    },
    put: async (path: string, body: Record<string, unknown>) => {
      calls.push(`PUT ${path}`);
      Object.assign(users.get(USER_ID)!, body);
      return { success: true, id: USER_ID };
    },
    delete: async (path: string) => {
      calls.push(`DELETE ${path}`);
      if (path.endsWith("/reporter-token")) {
        users.get(USER_ID)!.hasApiKey = false;
        return { success: true };
      }
      users.delete(USER_ID);
      return { success: true };
    },
  };
  const noLegacyReads = {
    getUserAnyStatus: async () => {
      assert.fail("users must be read from Identity while the flag is enabled");
    },
    getUserById: async () => {
      assert.fail("users must be read from Identity while the flag is enabled");
    },
    createUser: async () => {
      assert.fail(
        "users must be written to Identity while the flag is enabled",
      );
    },
    updateUser: async () => {
      assert.fail(
        "users must be written to Identity while the flag is enabled",
      );
    },
    deleteUser: async () => {
      assert.fail(
        "users must be written to Identity while the flag is enabled",
      );
    },
  };

  const service = new AdminMutationService(
    { usersViaIdentity: true, jwtSecretKey: "test-secret" } as never,
    {
      append: async (entry: AuditLogEntry) => {
        auditRows.push(entry);
      },
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    noLegacyReads as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    identity as never,
  );
  return { service, calls, auditRows, users, identityCreateBodies };
}

test("user CRUD and reporter token lifecycle use Identity and retain audit rows", async () => {
  const { service, calls, auditRows, users, identityCreateBodies } =
    makeService();
  const created = await service.createUser(context, {
    name: "reporter",
    isActive: true,
    isReporter: true,
    reportMode: "event",
  } as never);

  assert.deepEqual(created, {
    id: USER_ID,
    resetToken: "one-time-reset-token",
  });
  assert.equal("isAdmin" in identityCreateBodies[0]!, false);
  await service.updateUser(context, USER_ID, {
    name: "renamed-reporter",
    isActive: true,
    isReporter: true,
    reportMode: "ping",
  } as never);
  assert.deepEqual(await service.createReporterToken(context, USER_ID), {
    token: "reporter-token",
  });
  assert.deepEqual(await service.deleteReporterToken(context, USER_ID), {
    success: true,
    id: USER_ID,
  });
  await service.deleteUser(context, USER_ID);

  assert.deepEqual(calls, [
    "POST /internal/v1/users",
    `GET /internal/v1/users/${USER_ID}`,
    `PUT /internal/v1/users/${USER_ID}`,
    `GET /internal/v1/users/${USER_ID}`,
    `POST /internal/v1/users/${USER_ID}/reporter-token`,
    `GET /internal/v1/users/${USER_ID}`,
    `DELETE /internal/v1/users/${USER_ID}/reporter-token`,
    `GET /internal/v1/users/${USER_ID}`,
    `DELETE /internal/v1/users/${USER_ID}`,
  ]);
  assert.equal(users.size, 0);
  assert.equal(auditRows.length, 5);
  assert.ok(
    auditRows.every((row) =>
      row.changes.every((change) => !String(change.field).includes("token")),
    ),
  );
});
