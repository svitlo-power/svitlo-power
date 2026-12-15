import assert from "node:assert/strict";
import { test } from "node:test";
import { Types } from "mongoose";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Message mutation tests (Phase 6.2b, #218): create/update recompute the
 * `migrated` flag from an error-free Processing preview, state patch, and
 * delete — each audited with its field diff.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };
const KNOWN_BOT_ID = new Types.ObjectId().toHexString();

function makeService(previewFails = false) {
  const auditRows: AuditLogEntry[] = [];
  const store = new Map<string, Record<string, unknown>>();

  const messages = {
    create: async (data: Record<string, unknown>) => {
      const id = new Types.ObjectId().toHexString();
      const record = { id, ...data };
      store.set(id, record);
      return record;
    },
    getMessage: async (id: string) => {
      const found = store.get(id);
      if (!found) return null;
      return {
        id,
        channelId: found.channel_id,
        name: found.name,
        messageTemplate: found.message_template,
        shouldSendTemplate: found.should_send_template,
        timeoutTemplate: found.timeout_template,
        templateMacros: found.template_macros,
        botId: found.bot
          ? String((found.bot as { $id?: unknown }).$id ?? found.bot)
          : null,
        lastSentTime: null,
        enabled: found.enabled,
        language: found.language,
        migrated: found.migrated === true,
        stationIds: (found.stations as unknown[]).map((s) =>
          String((s as { $id?: unknown }).$id ?? s),
        ),
      };
    },
    update: async (id: string, data: Record<string, unknown>) => {
      const found = store.get(id);
      if (!found) return null;
      Object.assign(found, data);
      return { id, ...found };
    },
    delete: async (id: string) => store.delete(id),
    saveState: async (id: string, state: boolean) => {
      const found = store.get(id);
      if (!found) return false;
      found.enabled = state;
      return true;
    },
  };

  const previewRequests: Array<Record<string, unknown>> = [];
  const preview = {
    preview: async (request: Record<string, unknown>) => {
      previewRequests.push(request);
      if (previewFails) throw new Error("render failed");
      return { success: true };
    },
  };

  const knownStationId = new Types.ObjectId().toHexString();
  const bots = {
    getBot: async (id: string) =>
      id === KNOWN_BOT_ID
        ? { id, token: "t", enabled: true, hookEnabled: false }
        : null,
  };
  const stations = {
    getStation: async (id: string) =>
      id === knownStationId ? { id, stationId: 42, connectionId: null } : null,
  };

  const service = new AdminMutationService(
    {} as never,
    {
      append: async (entry: AuditLogEntry) => {
        auditRows.push(entry);
      },
    } as never,
    {} as never,
    stations as never,
    {} as never,
    bots as never,
    {} as never,
    {} as never,
    messages as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    preview as never,
  );

  return { service, auditRows, store, knownStationId, previewRequests };
}

const body = {
  name: "Morning",
  channelId: "-100123",
  stations: [] as string[],
  botId: KNOWN_BOT_ID,
  templateMacros: null,
  messageTemplate: "return 'hi';",
  shouldSendTemplate: "return true;",
  timeoutTemplate: "return 300;",
  enabled: true,
  language: "en",
};

test("createMessage marks migrated=true after an error-free preview", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.createMessage(context, body as never);

  assert.equal(store.get(result.id)?.migrated, true);
  assert.equal(auditRows[0].action, "create");
  assert.ok(
    auditRows[0].changes.some(
      (change) => change.field === "migrated" && change.next === true,
    ),
  );
});

test("createMessage stores bot/station links as DBRefs", async () => {
  const { service, store, knownStationId } = makeService();

  const result = await service.createMessage(context, {
    ...body,
    stations: [knownStationId],
  } as never);

  const stored = store.get(result.id);
  const botRef = stored?.bot as { $ref: string; $id: unknown };
  assert.equal(botRef.$ref, "bots");
  assert.equal(String(botRef.$id), body.botId);
  const stationRefs = stored?.stations as Array<{ $ref: string; $id: unknown }>;
  assert.equal(stationRefs.length, 1);
  assert.equal(stationRefs[0].$ref, "stations");
  assert.equal(String(stationRefs[0].$id), knownStationId);
});

test("createMessage stores bot=null for an unknown bot (legacy parity)", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.createMessage(context, {
    ...body,
    botId: new Types.ObjectId().toHexString(),
  } as never);

  assert.equal(store.get(result.id)?.bot, null);
  // Absent -> null is not a change, so the audit records no bot field.
  assert.ok(!auditRows[0].changes.some((change) => change.field === "bot"));
});

test("createMessage answers 404 for an unknown station and audits nothing", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.createMessage(context, {
      ...body,
      stations: [new Types.ObjectId().toHexString()],
    } as never),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});

test("createMessage stays migrated=false when the preview fails", async () => {
  const { service, store } = makeService(true);

  const result = await service.createMessage(context, body as never);

  assert.equal(store.get(result.id)?.migrated, false);
});

test("updateMessage previews with the existing id (real lastSentTime)", async () => {
  const { service, previewRequests } = makeService();
  const created = await service.createMessage(context, body as never);
  previewRequests.length = 0;

  await service.updateMessage(context, created.id, body as never);

  assert.equal(previewRequests[0].id, created.id);
});

test("updateMessage audits only the changed fields", async () => {
  const { service, auditRows } = makeService();
  const created = await service.createMessage(context, body as never);
  auditRows.length = 0;

  await service.updateMessage(context, created.id, {
    ...body,
    name: "Evening",
  } as never);

  assert.deepEqual(auditRows[0].changes, [
    { field: "name", prev: "Morning", next: "Evening", type: "string" },
  ]);
});

test("saveMessageState toggles enabled and audits the diff", async () => {
  const { service, auditRows } = makeService();
  const created = await service.createMessage(context, body as never);
  auditRows.length = 0;

  await service.saveMessageState(context, created.id, false);

  assert.deepEqual(auditRows[0].changes, [
    { field: "enabled", prev: true, next: false, type: "boolean" },
  ]);
});

test("deleteMessage removes the message; unknown ids answer 404", async () => {
  const { service, store } = makeService();
  const created = await service.createMessage(context, body as never);

  await service.deleteMessage(context, created.id);
  assert.equal(store.has(created.id), false);

  await assert.rejects(
    service.deleteMessage(context, created.id),
    (error: { status?: number }) => error.status === 404,
  );
});
