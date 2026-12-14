import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Setting mutation tests (Phase 6.2b, #218): single + bulk writes, the
 * read-only 409, the unknown-key 404/false, and per-key audit diffs.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };

function makeService(failKey?: string) {
  const auditRows: AuditLogEntry[] = [];
  const store = new Map<string, Record<string, unknown>>([
    [
      "estimate_discharge_period_minutes",
      {
        key: "estimate_discharge_period_minutes",
        label: { en: "Estimate window" },
        description: { en: "Minutes" },
        setting_type: "number",
        default_value: 25,
        value: 25,
        validation: null,
        editable: true,
        category_id: "cat1",
        created_at: new Date("2026-01-01T00:00:00.000Z"),
        updated_at: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
    [
      "locked_key",
      {
        key: "locked_key",
        label: { en: "Locked" },
        description: { en: "Read only" },
        setting_type: "text",
        default_value: "x",
        value: "x",
        validation: null,
        editable: false,
        category_id: "cat1",
        created_at: new Date("2026-01-01T00:00:00.000Z"),
        updated_at: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
    [
      "second_key",
      {
        key: "second_key",
        label: { en: "Second" },
        description: { en: "Second editable key" },
        setting_type: "number",
        default_value: 1,
        value: 1,
        validation: null,
        editable: true,
        category_id: "cat1",
        created_at: new Date("2026-01-01T00:00:00.000Z"),
        updated_at: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
  ]);

  const settings = {
    // A copy, as a lean Mongoose read returns: the service snapshots the
    // before-value from this read, so it must not alias the stored document.
    getSetting: async (key: string) => {
      const found = store.get(key);
      return found ? { ...found } : null;
    },
    setValue: async (key: string, value: unknown) => {
      if (key === failKey) throw new Error("simulated Mongo failure");
      const found = store.get(key);
      if (!found) return null;
      found.value = value;
      found.updated_at = new Date();
      return { ...found };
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
    settings as never,
    {} as never,
    {} as never,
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

test("updateSetting writes the value and audits the diff", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.updateSetting(
    context,
    "estimate_discharge_period_minutes",
    30,
  );

  assert.equal(store.get("estimate_discharge_period_minutes")?.value, 30);
  assert.equal(result?.value, 30);
  assert.deepEqual(auditRows[0].changes, [
    { field: "value", prev: 25, next: 30, type: "number" },
  ]);
});

test("updateSetting answers 404 for an unknown key", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.updateSetting(context, "missing_key", 1),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});

test("updateSetting answers 409 for a read-only key", async () => {
  const { service, auditRows } = makeService();

  await assert.rejects(
    service.updateSetting(context, "locked_key", "y"),
    (error: { status?: number }) => error.status === 409,
  );
  assert.equal(auditRows.length, 0);
});

test("bulkUpdateSettings audits one row per updated key only", async () => {
  const { service, auditRows } = makeService();

  const results = await service.bulkUpdateSettings(context, {
    estimate_discharge_period_minutes: 40,
    missing_key: 1,
  });

  assert.deepEqual(results, {
    estimate_discharge_period_minutes: true,
    missing_key: false,
  });
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].resourceId, "estimate_discharge_period_minutes");
  assert.deepEqual(auditRows[0].changes, [
    { field: "value", prev: 25, next: 40, type: "number" },
  ]);
});

test("bulkUpdateSettings audits earlier keys before a mid-loop failure", async () => {
  const { service, auditRows, store } = makeService("second_key");

  await assert.rejects(
    service.bulkUpdateSettings(context, {
      estimate_discharge_period_minutes: 40,
      second_key: 2,
    }),
    /simulated Mongo failure/,
  );
  // The first key landed written AND audited; the failing key wrote nothing.
  assert.equal(store.get("estimate_discharge_period_minutes")?.value, 40);
  assert.equal(store.get("second_key")?.value, 1);
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].resourceId, "estimate_discharge_period_minutes");
});

test("bulkUpdateSettings rejects the whole batch on a read-only key", async () => {
  const { service, auditRows, store } = makeService();

  await assert.rejects(
    service.bulkUpdateSettings(context, {
      estimate_discharge_period_minutes: 40,
      locked_key: "y",
    }),
    (error: { status?: number }) => error.status === 409,
  );
  // Nothing was written: the read-only check runs before any setValue.
  assert.equal(store.get("estimate_discharge_period_minutes")?.value, 25);
  assert.equal(auditRows.length, 0);
});
