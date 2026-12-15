import assert from "node:assert/strict";
import { test } from "node:test";
import { Types } from "mongoose";
import { AdminMutationService } from "../src/http/admin-mutation.service.js";
import type { AuditLogEntry } from "../src/database/repositories/audit-log.repository.js";

/**
 * Building mutation tests (Phase 6.2b, #218): create/update/delete through
 * the Processing, including the audit diff and the delete renumbering.
 */

const context = { actorSub: "admin@example.com", requestId: "req-1" };

function makeService() {
  const auditRows: AuditLogEntry[] = [];
  const refreshRequests: Array<{ reason: string; requestedBy?: string }> = [];
  const buildings = new Map<string, Record<string, unknown>>();

  const dashboard = {
    createBuilding: async (data: Record<string, unknown>) => {
      const id = new Types.ObjectId().toHexString();
      buildings.set(id, { id, ...data });
      return { id, ...data };
    },
    getBuildingById: async (id: string) => {
      const found = buildings.get(id);
      if (!found) return null;
      return {
        id,
        name: found.name,
        color: found.color,
        enabled: found.enabled,
        order: found.order,
        stationId: found.station ? String(found.station) : null,
        reportUserIds: (found.report_users as unknown[]).map(String),
      };
    },
    editBuilding: async (id: string, data: Record<string, unknown>) => {
      buildings.set(id, { id, ...data });
      return { id, ...data };
    },
    deleteBuilding: async (id: string) => {
      buildings.delete(id);
    },
    getBuildings: async () =>
      [...buildings.values()]
        .sort((a, b) => (a.order as number) - (b.order as number))
        .map((b) => ({
          id: b.id as string,
          name: b.name,
          color: b.color,
          enabled: b.enabled,
          order: b.order,
          stationId: b.station ? String(b.station) : null,
          reportUserIds: (b.report_users as unknown[]).map(String),
        })),
    reorderBuildings: async (list: { id: string }[]) => {
      list.forEach((building, index) => {
        const found = buildings.get(building.id);
        if (found) found.order = index + 1;
      });
    },
  };

  const knownStationId = new Types.ObjectId().toHexString();
  const knownUserId = new Types.ObjectId().toHexString();
  const stations = {
    getStation: async (id: string) =>
      id === knownStationId ? { id, stationId: 42, connectionId: null } : null,
  };
  const users = {
    getUserById: async (id: string) => (id === knownUserId ? { id } : null),
  };

  const service = new AdminMutationService(
    {} as never,
    {
      append: async (entry: AuditLogEntry) => {
        auditRows.push(entry);
      },
    } as never,
    dashboard as never,
    stations as never,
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
    {
      request: async (reason: string, requestedBy?: string) => {
        refreshRequests.push({ reason, requestedBy });
        return { published: true, version: 7, epoch: 1, coalesced: false };
      },
    } as never,
    {
      refreshNotification: () => undefined,
      refreshNotificationError: () => undefined,
      setRefreshAcknowledgement: () => undefined,
    } as never,
  );

  return {
    service,
    auditRows,
    buildings,
    knownStationId,
    knownUserId,
    refreshRequests,
  };
}

const body = {
  name: { en: "Home" },
  color: "#fff",
  enabled: true,
  order: 1,
  stationId: null,
  reportUserIds: [] as string[],
};

test("createBuilding stores the building and audits every field", async () => {
  const { service, auditRows, buildings } = makeService();

  const result = await service.createBuilding(context, body as never);

  assert.equal(result.success, true);
  assert.equal(buildings.size, 1);
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].action, "create");
  assert.equal(auditRows[0].resource, "building");
  assert.equal(auditRows[0].resourceId, result.id);
  assert.ok(
    auditRows[0].changes.some(
      (change) => change.field === "color" && change.next === "#fff",
    ),
  );
});

test("building mutations request an in-process snapshot refresh (#225)", async () => {
  const { service, refreshRequests } = makeService();

  const created = await service.createBuilding(context, body as never);
  await service.updateBuilding(context, created.id, body as never);
  await service.deleteBuilding(context, created.id);

  assert.deepEqual(
    refreshRequests.map((request) => request.reason),
    ["buildings-change", "buildings-change", "buildings-change"],
  );
  assert.ok(
    refreshRequests.every(
      (request) => request.requestedBy === "processing-admin-mutation",
    ),
  );
});

test("updateBuilding audits only the fields that changed", async () => {
  const { service, auditRows } = makeService();
  const created = await service.createBuilding(context, body as never);
  auditRows.length = 0;

  await service.updateBuilding(context, created.id, {
    ...body,
    color: "#000",
  } as never);

  assert.equal(auditRows.length, 1);
  assert.deepEqual(auditRows[0].changes, [
    { field: "color", prev: "#fff", next: "#000", type: "string" },
  ]);
});

test("createBuilding resolves links like legacy and stores DBRefs", async () => {
  const { service, buildings, knownStationId, knownUserId } = makeService();
  const missingUserId = new Types.ObjectId().toHexString();

  const result = await service.createBuilding(context, {
    ...body,
    stationId: knownStationId,
    reportUserIds: [knownUserId, missingUserId],
  } as never);

  const stored = buildings.get(result.id);
  // DBRef shape so Beanie fetch_links reads resolve the links on rollback.
  const stationRef = stored?.station as { $ref: string; $id: unknown };
  assert.equal(stationRef.$ref, "stations");
  assert.equal(String(stationRef.$id), knownStationId);
  const userRefs = stored?.report_users as Array<{
    $ref: string;
    $id: unknown;
  }>;
  assert.equal(userRefs.length, 1);
  assert.equal(userRefs[0].$ref, "users");
  assert.equal(String(userRefs[0].$id), knownUserId);

  // An unresolvable station becomes null, as in the legacy service.
  const second = await service.createBuilding(context, {
    ...body,
    order: 2,
    stationId: new Types.ObjectId().toHexString(),
  } as never);
  assert.equal(buildings.get(second.id)?.station, null);
});

test("updateBuilding answers 404 for an unknown id and audits nothing", async () => {
  const { service, auditRows } = makeService();
  const missing = new Types.ObjectId().toHexString();

  await assert.rejects(
    service.updateBuilding(context, missing, body as never),
    (error: { status?: number }) => error.status === 404,
  );
  assert.equal(auditRows.length, 0);
});

test("deleteBuilding removes the building, renumbers, and audits the removal", async () => {
  const { service, auditRows, buildings } = makeService();
  const first = await service.createBuilding(context, body as never);
  const second = await service.createBuilding(context, {
    ...body,
    order: 2,
  } as never);
  auditRows.length = 0;

  await service.deleteBuilding(context, first.id);

  assert.equal(buildings.has(first.id), false);
  assert.equal(buildings.get(second.id)?.order, 1);
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].action, "delete");
  assert.ok(auditRows[0].changes.every((change) => change.next === null));
});
