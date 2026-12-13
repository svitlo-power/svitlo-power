import assert from "node:assert/strict";
import { test } from "node:test";
import { Types } from "mongoose";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Bot mutation tests (Phase 6.2b, #218): create/update/delete with the
 * Telegram webhook (un)registration as part of the mutation, and the token
 * redacted from the audit diff.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };

function makeService() {
  const auditRows: AuditLogEntry[] = [];
  const webhookCalls: { id: string; token: string | null; hook: boolean }[] =
    [];
  const store = new Map<string, Record<string, unknown>>();

  const bots = {
    createBot: async (data: Record<string, unknown>) => {
      const id = new Types.ObjectId().toHexString();
      const record = {
        id,
        token: data.token ?? null,
        enabled: data.enabled,
        hookEnabled: data.hook_enabled,
      };
      store.set(id, record);
      return record;
    },
    getBot: async (id: string) => store.get(id) ?? null,
    updateBot: async (id: string, data: Record<string, unknown>) => {
      const found = store.get(id);
      if (!found) return null;
      found.enabled = data.enabled;
      found.hookEnabled = data.hook_enabled;
      return { ...found };
    },
    deleteBot: async (id: string) => store.delete(id),
  };

  const webhook = {
    syncWebhook: async (id: string, token: string | null, hook: boolean) => {
      webhookCalls.push({ id, token, hook });
    },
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
    bots as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    webhook as never,
    {} as never,
  );

  return { service, auditRows, webhookCalls, store };
}

test("createBot registers the webhook when enabled and redacts the token in audit", async () => {
  const { service, auditRows, webhookCalls } = makeService();

  const result = await service.createBot(context, {
    token: "secret-token",
    enabled: true,
    hookEnabled: true,
  } as never);

  assert.equal(result.success, true);
  assert.deepEqual(webhookCalls, [
    { id: result.id, token: "secret-token", hook: true },
  ]);
  const tokenChange = auditRows[0].changes.find(
    (change) => change.field === "token",
  );
  assert.deepEqual(tokenChange, {
    field: "token",
    prev: "changed",
    next: "changed",
    type: "string",
  });
  assert.ok(!JSON.stringify(auditRows).includes("secret-token"));
});

test("createBot does not register the webhook when disabled", async () => {
  const { service, webhookCalls } = makeService();

  await service.createBot(context, {
    token: "t",
    enabled: false,
    hookEnabled: true,
  } as never);

  assert.equal(webhookCalls.length, 0);
});

test("updateBot unregisters the webhook when disabled", async () => {
  const { service, webhookCalls } = makeService();
  const created = await service.createBot(context, {
    token: "t",
    enabled: true,
    hookEnabled: true,
  } as never);
  webhookCalls.length = 0;

  await service.updateBot(context, created.id, {
    enabled: false,
    hookEnabled: true,
  } as never);

  assert.deepEqual(webhookCalls, [{ id: created.id, token: "t", hook: false }]);
});

test("deleteBot removes the bot and unregisters the webhook", async () => {
  const { service, webhookCalls, store } = makeService();
  const created = await service.createBot(context, {
    token: "t",
    enabled: true,
    hookEnabled: true,
  } as never);
  webhookCalls.length = 0;

  await service.deleteBot(context, created.id);

  assert.equal(store.has(created.id), false);
  assert.deepEqual(webhookCalls, [{ id: created.id, token: "t", hook: false }]);
});

test("updateBot answers 404 for an unknown bot", async () => {
  const { service, auditRows } = makeService();
  const missing = new Types.ObjectId().toHexString();

  await assert.rejects(
    service.updateBot(context, missing, {
      enabled: true,
      hookEnabled: true,
    } as never),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});
