import assert from "node:assert/strict";
import { test } from "node:test";
import { SecretCipher } from "@svitlo-power/shared-typescript";
import { StationConnectionSeederService } from "../src/stations/station-connection-seeder.service.js";

/**
 * Default-connection seeding tests (#218): mirrors the legacy
 * `StationConnectionsService._migrate` — create from env only when the
 * collection is empty and every required value is set, then attach
 * unassigned stations to the first connection.
 */

const SECRET_KEY = "test-secret-key";
const cipher = new SecretCipher(SECRET_KEY);

function makeService(options: {
  count: number;
  connections?: Array<{ id: string }>;
  config?: Record<string, unknown>;
}) {
  const added: Array<Record<string, unknown>> = [];
  const assigned: string[] = [];

  const stationConnections = {
    count: async () => options.count,
    addConnection: async (data: Record<string, unknown>) => {
      added.push(data);
      return { id: "conn-new" };
    },
    getConnections: async () => options.connections ?? [],
  };
  const stations = {
    assignConnectionToUnassigned: async (id: string) => {
      assigned.push(id);
    },
  };

  const service = new StationConnectionSeederService(
    {
      secretKey: SECRET_KEY,
      deyeBaseUrl: "https://eu1.deyecloud.com",
      deyeAppId: "app-1",
      deyeAppSecret: "secret-1",
      deyeEmail: "admin@example.com",
      deyePassword: "password-1",
      deyeSyncStationsOnPoll: true,
      stationConnectionsViaProcessing: true,
      ...options.config,
    } as never,
    stationConnections as never,
    stations as never,
  );

  return { service, added, assigned };
}

test("seeds the default connection from env and assigns unassigned stations", async () => {
  const { service, added, assigned } = makeService({
    count: 0,
    connections: [{ id: "conn-new" }],
  });

  await service.seed();

  assert.equal(added.length, 1);
  assert.equal(added[0].name, "Default");
  assert.equal(added[0].base_url, "https://eu1.deyecloud.com");
  assert.equal(added[0].sync_stations_on_poll, true);
  // Secrets are stored Fernet-encrypted, never plaintext.
  assert.equal(cipher.decrypt(added[0].app_secret as string), "secret-1");
  assert.equal(cipher.decrypt(added[0].password as string), "password-1");
  assert.deepEqual(assigned, ["conn-new"]);
});

test("skips seeding when connections already exist but still assigns stations", async () => {
  const { service, added, assigned } = makeService({
    count: 2,
    connections: [{ id: "conn-first" }],
  });

  await service.seed();

  assert.equal(added.length, 0);
  assert.deepEqual(assigned, ["conn-first"]);
});

test("skips seeding when a required env value is missing", async () => {
  const { service, added, assigned } = makeService({
    count: 0,
    connections: [],
    config: { deyeAppSecret: "" },
  });

  await service.seed();

  assert.equal(added.length, 0);
  assert.deepEqual(assigned, []);
});

test("does nothing while the back-end owns station connections (rollback)", async () => {
  const { service, added, assigned } = makeService({
    count: 0,
    connections: [{ id: "conn-first" }],
    config: { stationConnectionsViaProcessing: false },
  });

  await service.seed();

  assert.equal(added.length, 0);
  assert.deepEqual(assigned, []);
});

test("onModuleInit logs and swallows seeding failures", async () => {
  const { service } = makeService({ count: 0 });
  (service as never as { stationConnections: unknown }).stationConnections = {
    count: async () => {
      throw new Error("db down");
    },
  };

  await service.onModuleInit();
});
