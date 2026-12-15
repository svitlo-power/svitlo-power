import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Push-topic mutation tests (Phase 6.2b, #218): state toggle by key with
 * the enabled diff audited; unknown keys answer 404.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };

function makeService() {
  const auditRows: AuditLogEntry[] = [];
  const store = new Map<string, Record<string, unknown>>([
    [
      "outages",
      {
        id: "t1",
        key: "outages",
        name: { en: "Outages" },
        description: { en: "Outage alerts" },
        enabled: true,
        order: 0,
      },
    ],
  ]);

  const pushTopics = {
    // A copy, as a lean Mongoose read returns: the service diffs against
    // this snapshot, so it must not alias the stored document.
    getTopic: async (key: string) => {
      const found = store.get(key);
      return found ? { ...found } : null;
    },
    setEnabled: async (key: string, enabled: boolean) => {
      const found = store.get(key);
      if (!found) return false;
      found.enabled = enabled;
      return true;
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
    {} as never,
    {} as never,
    pushTopics as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  return { service, auditRows, store };
}

test("setPushTopicState toggles enabled and audits the diff", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.setPushTopicState(context, "outages", false);

  assert.deepEqual(result, { success: true, id: "outages" });
  assert.equal(store.get("outages")?.enabled, false);
  assert.deepEqual(auditRows[0].changes, [
    { field: "enabled", prev: true, next: false, type: "boolean" },
  ]);
  assert.equal(auditRows[0].resource, "push_topic");
  assert.equal(auditRows[0].resourceId, "outages");
});

test("setPushTopicState answers 404 for an unknown key", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.setPushTopicState(context, "missing", true),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});
