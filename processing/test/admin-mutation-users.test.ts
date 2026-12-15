import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Types } from "mongoose";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * User mutation tests (Phase 6.2b, #218): split create/update, delete, and
 * reporter-token minting (HS256 JWT for reporters, API key otherwise), with
 * secrets redacted from the audit diffs.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };
const JWT_SECRET = "test-jwt-secret";

function makeService(jwtSecret: string = JWT_SECRET) {
  const auditRows: AuditLogEntry[] = [];
  const store = new Map<string, Record<string, unknown>>();

  const users = {
    // Mirrors the real repository: lookups filter on is_active.
    getUser: async (name: string) => {
      for (const user of store.values()) {
        if (user.name === name && user.is_active === true)
          return toRecord(user);
      }
      return null;
    },
    getUserById: async (id: string) => {
      const found = store.get(id);
      return found && found.is_active === true ? toRecord(found) : null;
    },
    // Any-status lookup for the create-duplicate check.
    getUserAnyStatus: async (name: string) => {
      for (const user of store.values()) {
        if (user.name === name) return toRecord(user);
      }
      return null;
    },
    createUser: async (data: Record<string, unknown>) => {
      const id = new Types.ObjectId().toHexString();
      const record = { id, ...data };
      store.set(id, record);
      return toRecord(record);
    },
    updateUser: async (id: string, data: Record<string, unknown>) => {
      const found = store.get(id);
      if (!found) return null;
      Object.assign(found, data);
      return toRecord(found);
    },
    deleteUser: async (id: string) => store.delete(id),
  };

  function toRecord(user: Record<string, unknown>) {
    return {
      id: user.id as string,
      name: user.name as string,
      isActive: user.is_active as boolean,
      isReporter: user.is_reporter as boolean,
      isAdmin: user.is_admin as boolean,
      reportMode: (user.report_mode ?? null) as "ping" | "event" | null,
      hasApiKey: user.api_key !== null && user.api_key !== undefined,
      apiKey: (user.api_key ?? null) as string | null,
    };
  }

  const service = new AdminMutationService(
    { jwtSecretKey: jwtSecret } as never,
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
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  return { service, auditRows, store };
}

test("createReporterToken refuses to mint with an empty JWT secret", async () => {
  const { service, auditRows } = makeService("");
  const created = await service.createUser(context, {
    name: "reporter1",
    isActive: true,
    isReporter: true,
    reportMode: "event",
  } as never);
  auditRows.length = 0;

  await assert.rejects(
    service.createReporterToken(context, created.id),
    /JWT_SECRET_KEY is not configured/,
  );
  assert.equal(auditRows.length, 0);
});

test("inactive users are not found by write paths (legacy parity)", async () => {
  const { service, store } = makeService();
  const created = await service.createUser(context, {
    name: "alice",
    isActive: true,
    isReporter: false,
    reportMode: null,
  } as never);
  store.get(created.id)!.is_active = false;

  const body = {
    name: "alice",
    isActive: true,
    isReporter: false,
    reportMode: null,
  } as never;
  const notFound = (error: { status?: number }) => error.status === 404;
  await assert.rejects(service.updateUser(context, created.id, body), notFound);
  await assert.rejects(service.deleteUser(context, created.id), notFound);
  await assert.rejects(
    service.createReporterToken(context, created.id),
    notFound,
  );
  await assert.rejects(
    service.deleteReporterToken(context, created.id),
    notFound,
  );
});

test("createUser for a non-reporter returns a reset token and redacts it in audit", async () => {
  const { service, auditRows } = makeService();

  const result = await service.createUser(context, {
    name: "alice",
    isActive: true,
    isReporter: false,
    reportMode: null,
  } as never);

  assert.ok(result.id);
  assert.ok(result.resetToken);
  assert.ok(!JSON.stringify(auditRows).includes(result.resetToken as string));
  const resetChange = auditRows[0].changes.find(
    (change) => change.field === "password_reset_token",
  );
  assert.equal(resetChange?.next, "changed");
});

test("createUser for a reporter requires a report mode and mints no reset token", async () => {
  const { service } = makeService();

  const result = await service.createUser(context, {
    name: "reporter1",
    isActive: true,
    isReporter: true,
    reportMode: "event",
  } as never);

  assert.equal(result.resetToken, null);
  await assert.rejects(
    service.createUser(context, {
      name: "reporter2",
      isActive: true,
      isReporter: true,
      reportMode: null,
    } as never),
    (error: { status?: number }) => error.status === 409,
  );
});

test("createUser answers 409 for a duplicate name", async () => {
  const { service } = makeService();
  await service.createUser(context, {
    name: "alice",
    isActive: true,
    isReporter: false,
    reportMode: null,
  } as never);

  await assert.rejects(
    service.createUser(context, {
      name: "alice",
      isActive: true,
      isReporter: false,
      reportMode: null,
    } as never),
    (error: { status?: number }) => error.status === 409,
  );
});

test("createUser answers 409 when an inactive user holds the name", async () => {
  const { service, auditRows, store } = makeService();
  await service.createUser(context, {
    name: "alice",
    isActive: false,
    isReporter: false,
    reportMode: null,
  } as never);
  auditRows.length = 0;

  await assert.rejects(
    service.createUser(context, {
      name: "alice",
      isActive: true,
      isReporter: false,
      reportMode: null,
    } as never),
    (error: { status?: number }) => error.status === 409,
  );
  // No duplicate created, nothing audited for the rejected attempt.
  assert.equal(store.size, 1);
  assert.equal(auditRows.length, 0);
});

test("createReporterToken mints a verifiable HS256 JWT for reporters", async () => {
  const { service, store } = makeService();
  const created = await service.createUser(context, {
    name: "reporter1",
    isActive: true,
    isReporter: true,
    reportMode: "ping",
  } as never);

  const { token } = await service.createReporterToken(context, created.id);

  const [header, payload, signature] = token.split(".");
  const expected = createHmac("sha256", JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");
  assert.equal(signature, expected);
  const claims = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  assert.equal(claims.sub, "reporter1");
  assert.equal(claims.type, "access");
  assert.equal(claims.is_reporter, true);
  assert.equal(claims.exp, undefined);
  assert.equal(store.get(created.id)?.api_key, token);
});

test("createReporterToken mints an API key for non-reporters", async () => {
  const { service } = makeService();
  const created = await service.createUser(context, {
    name: "alice",
    isActive: true,
    isReporter: false,
    reportMode: null,
  } as never);

  const { token } = await service.createReporterToken(context, created.id);

  assert.equal(token.length, 64);
  assert.ok(!token.includes("."));
});

test("updateUser leaving reporter mode clears the stored API key", async () => {
  const { service, store } = makeService();
  const created = await service.createUser(context, {
    name: "reporter1",
    isActive: true,
    isReporter: true,
    reportMode: "event",
  } as never);
  await service.createReporterToken(context, created.id);
  assert.ok(store.get(created.id)?.api_key);

  await service.updateUser(context, created.id, {
    name: "reporter1",
    isActive: true,
    isReporter: false,
    reportMode: null,
  } as never);

  assert.equal(store.get(created.id)?.api_key, null);
  assert.equal(store.get(created.id)?.is_reporter, false);
});

test("deleteUser removes the user; unknown ids answer 404", async () => {
  const { service, store } = makeService();
  const created = await service.createUser(context, {
    name: "alice",
    isActive: true,
    isReporter: false,
    reportMode: null,
  } as never);

  await service.deleteUser(context, created.id);
  assert.equal(store.has(created.id), false);

  await assert.rejects(
    service.deleteUser(context, created.id),
    (error: { status?: number }) => error.status === 404,
  );
});
