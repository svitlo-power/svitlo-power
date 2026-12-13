import assert from "node:assert/strict";
import { test } from "node:test";
import { Types } from "mongoose";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Station mutation tests (Phase 6.2b, #218): admin edit with SOC-override
 * normalisation against the global settings, plus the audit diff.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };

function makeService() {
  const auditRows: AuditLogEntry[] = [];
  const stationId = new Types.ObjectId().toHexString();
  const stored: Record<string, unknown> = {
    enabled: true,
    order: 1,
    batteryCapacity: 10,
    stationAlias: { en: "Home" },
    dischargeTargetSoc: null,
    chargeTargetSoc: 80,
  };

  const stations = {
    getStation: async (id: string) =>
      id === stationId ? { id, stationId: 42, connectionId: null } : null,
    getAdminStation: async (id: string) =>
      id === stationId
        ? {
            id,
            stationId: 42,
            stationName: "Home",
            stationAlias: stored.stationAlias,
            connectionStatus: "ONLINE",
            gridInterconnectionType: null,
            lastUpdateTime: null,
            installedCapacity: null,
            batteryCapacity: stored.batteryCapacity,
            dischargeTargetSoc: stored.dischargeTargetSoc,
            chargeTargetSoc: stored.chargeTargetSoc,
            enabled: stored.enabled,
            order: stored.order,
            connectionId: null,
            connectionName: null,
          }
        : null,
    editStation: async (
      _id: string,
      data: Record<string, unknown>,
      normalize: (
        field: "discharge_target_soc" | "charge_target_soc",
        value: number | null,
      ) => Promise<number | null>,
    ) => {
      stored.enabled = data.enabled;
      stored.order = data.order;
      stored.batteryCapacity = data.batteryCapacity;
      stored.stationAlias = data.stationAlias;
      stored.dischargeTargetSoc = await normalize(
        "discharge_target_soc",
        data.dischargeTargetSoc as number | null,
      );
      stored.chargeTargetSoc = await normalize(
        "charge_target_soc",
        data.chargeTargetSoc as number | null,
      );
      return true;
    },
  };

  const settings = {
    getInt: async (key: string, fallback: number) =>
      key === "discharge_target_soc" ? 10 : fallback,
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

  return { service, auditRows, stationId, stored };
}

test("updateStation applies the edit and audits only changed fields", async () => {
  const { service, auditRows, stationId, stored } = makeService();

  const result = await service.updateStation(context, stationId, {
    enabled: false,
    order: 1,
    batteryCapacity: 10,
    alias: { en: "Home" },
    dischargeTargetSoc: null,
    chargeTargetSoc: 80,
  } as never);

  assert.deepEqual(result, { success: true, id: stationId });
  assert.equal(stored.enabled, false);
  assert.deepEqual(auditRows[0].changes, [
    { field: "enabled", prev: true, next: false, type: "boolean" },
  ]);
});

test("updateStation normalises an SOC override equal to the setting to null", async () => {
  const { service, stationId, stored } = makeService();

  await service.updateStation(context, stationId, {
    enabled: true,
    order: 1,
    batteryCapacity: 10,
    alias: { en: "Home" },
    dischargeTargetSoc: 10,
    chargeTargetSoc: 80,
  } as never);

  // 10 equals the global discharge_target_soc setting, so it stores null.
  assert.equal(stored.dischargeTargetSoc, null);
});

test("updateStation answers 404 for an unknown station", async () => {
  const { service, auditRows } = makeService();
  const missing = new Types.ObjectId().toHexString();

  await assert.rejects(
    service.updateStation(context, missing, {
      enabled: true,
      order: 1,
      batteryCapacity: null,
      alias: null,
      dischargeTargetSoc: null,
      chargeTargetSoc: null,
    } as never),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});
