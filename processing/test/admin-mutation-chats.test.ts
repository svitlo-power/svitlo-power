import assert from "node:assert/strict";
import { test } from "node:test";
import { Types } from "mongoose";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Chat mutation tests (Phase 6.2b, #218): direct allow, approve/reject via
 * the state patch, and disallow (allowed row → pending request again).
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };

function makeService() {
  const auditRows: AuditLogEntry[] = [];
  const allowed = new Map<string, Record<string, unknown>>();
  const requests = new Map<string, Record<string, unknown>>();

  const chats = {
    createAllowedChat: async (chatId: string, botId: string) => {
      const id = new Types.ObjectId().toHexString();
      const record = {
        id,
        chatId,
        botId,
        approveDate: new Date(),
      };
      allowed.set(id, record);
      return record;
    },
    getAllowedChat: async (id: string) => allowed.get(id) ?? null,
    getIsChatAllowed: async (chatId: string, botId: string) =>
      [...allowed.values()].some(
        (chat) => chat.chatId === chatId && chat.botId === botId,
      ),
    getChatRequest: async (id: string) => requests.get(id) ?? null,
    approveChatRequest: async (id: string) => {
      const request = requests.get(id);
      if (!request) return null;
      const newId = new Types.ObjectId().toHexString();
      allowed.set(newId, {
        id: newId,
        chatId: request.chatId,
        botId: request.botId,
        approveDate: new Date(),
      });
      requests.delete(id);
      return newId;
    },
    rejectChatRequest: async (id: string) => requests.delete(id),
    disallowChat: async (id: string) => {
      const chat = allowed.get(id);
      if (!chat) return null;
      const newId = new Types.ObjectId().toHexString();
      requests.set(newId, {
        id: newId,
        chatId: chat.chatId,
        botId: chat.botId,
        requestDate: new Date(),
      });
      allowed.delete(id);
      return newId;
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
    {} as never,
    {} as never,
    chats as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  return { service, auditRows, allowed, requests };
}

function seedRequest(requests: Map<string, Record<string, unknown>>) {
  const id = new Types.ObjectId().toHexString();
  requests.set(id, {
    id,
    chatId: "12345",
    botId: new Types.ObjectId().toHexString(),
    requestDate: new Date("2026-01-01T00:00:00.000Z"),
  });
  return id;
}

test("createAllowedChat allows a chat directly and audits it", async () => {
  const { service, auditRows, allowed } = makeService();
  const botId = new Types.ObjectId().toHexString();

  const result = await service.createAllowedChat(context, {
    chatId: "999",
    botId,
  } as never);

  assert.equal(allowed.has(result.id), true);
  assert.equal(auditRows[0].action, "create");
  assert.equal(auditRows[0].resource, "allowed_chat");
});

test("createAllowedChat answers 409 for an already-allowed pair", async () => {
  const { service, auditRows, allowed } = makeService();
  const botId = new Types.ObjectId().toHexString();
  await service.createAllowedChat(context, { chatId: "999", botId } as never);
  auditRows.length = 0;

  await assert.rejects(
    service.createAllowedChat(context, { chatId: "999", botId } as never),
    (error: { status?: number }) => error.status === 409,
  );
  // No duplicate row, nothing audited for the rejected attempt.
  assert.equal(allowed.size, 1);
  assert.equal(auditRows.length, 0);
});

test("patchChatRequest approved moves the request into allowed chats", async () => {
  const { service, auditRows, allowed, requests } = makeService();
  const requestId = seedRequest(requests);

  await service.patchChatRequest(context, requestId, "approved");

  assert.equal(requests.has(requestId), false);
  assert.equal(allowed.size, 1);
  assert.equal(auditRows[0].action, "approve");
  assert.equal(auditRows[0].resource, "chat_request");
});

test("patchChatRequest rejected drops the request", async () => {
  const { service, requests } = makeService();
  const requestId = seedRequest(requests);

  await service.patchChatRequest(context, requestId, "rejected");

  assert.equal(requests.has(requestId), false);
});

test("deleteAllowedChat disallows: allowed row becomes a pending request", async () => {
  const { service, auditRows, allowed, requests } = makeService();
  const created = await service.createAllowedChat(context, {
    chatId: "999",
    botId: new Types.ObjectId().toHexString(),
  } as never);
  auditRows.length = 0;

  await service.deleteAllowedChat(context, created.id);

  assert.equal(allowed.has(created.id), false);
  assert.equal(requests.size, 1);
  assert.equal(auditRows[0].action, "disallow");
});

test("patchChatRequest answers 404 for an unknown request", async () => {
  const { service, auditRows } = makeService();
  const missing = new Types.ObjectId().toHexString();

  await assert.rejects(
    service.patchChatRequest(context, missing, "approved"),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});
