import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Dashboard-config mutation tests (Phase 6.2b, #218): the config form writes
 * the backing settings (title always; schedule fields only when enabled),
 * fails when a backing setting is missing, and audits the combined diff.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };

function makeService(missing: string[] = []) {
  const auditRows: AuditLogEntry[] = [];
  const store = new Map<string, unknown>([
    ["dashboard_title", { en: "Old" }],
    ["dashboard_outages_schedule_enabled", false],
    ["dashboard_outages_schedule_region", null],
    ["dashboard_outages_schedule_dso", null],
    ["dashboard_outages_schedule_queue", null],
  ]);

  const settings = {
    getSetting: async (key: string) =>
      missing.includes(key) || !store.has(key)
        ? null
        : { key, value: store.get(key) },
    setValue: async (key: string, value: unknown) => {
      if (missing.includes(key) || !store.has(key)) return null;
      store.set(key, value);
      return { key, value };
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

test("updateDashboardConfig writes title + schedule settings and audits the diff", async () => {
  const { service, auditRows, store } = makeService();

  const result = await service.updateDashboardConfig(context, {
    title: { en: "New" },
    outagesSchedule: {
      enable: true,
      regionId: 25,
      dsoId: 902,
      queue: "1.1",
    },
  } as never);

  assert.equal(result.title.en, "New");
  assert.equal(result.outagesSchedule.enable, true);
  assert.equal(store.get("dashboard_outages_schedule_queue"), "1.1");
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].resource, "dashboard_config");
  const fields = auditRows[0].changes.map((change) => change.field);
  assert.ok(fields.includes("dashboard_title.value"));
  assert.ok(fields.includes("dashboard_outages_schedule_enabled.value"));
  assert.ok(fields.includes("dashboard_outages_schedule_queue.value"));
});

test("updateDashboardConfig with the schedule disabled writes only title + enabled", async () => {
  const { service, store } = makeService();
  store.set("dashboard_outages_schedule_queue", "9.9");

  await service.updateDashboardConfig(context, {
    title: { en: "New" },
    outagesSchedule: {
      enable: false,
      regionId: null,
      dsoId: null,
      queue: null,
    },
  } as never);

  assert.equal(store.get("dashboard_outages_schedule_enabled"), false);
  // Untouched, exactly as the legacy save_config leaves them.
  assert.equal(store.get("dashboard_outages_schedule_queue"), "9.9");
});

test("updateDashboardConfig fails when a backing setting is missing", async () => {
  const { service, auditRows } = makeService(["dashboard_title"]);

  await assert.rejects(
    service.updateDashboardConfig(context, {
      title: { en: "New" },
      outagesSchedule: null,
    } as never),
    /Unable to save dashboard settings/,
  );
  assert.equal(auditRows.length, 0);
});
