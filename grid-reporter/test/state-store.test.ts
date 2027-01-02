import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  StateStoreService,
  type StoredState,
} from "../src/state/state-store.service.js";

function storeAt(path: string): StateStoreService {
  return new StateStoreService({ statePath: path } as any);
}

function state(clientId: string, gridState: boolean | null): StoredState {
  return {
    client_id: clientId,
    station_id: 1,
    received_at: "2027-01-02T00:00:00.000Z",
    status: "ok",
    message: null,
    grid_state: gridState,
    grid_power: 0,
    generation_power: null,
    consumption_power: null,
    battery_soc: null,
    battery_power: null,
    charge_power: null,
    discharge_power: null,
    purchase_power: null,
    wire_power: null,
    irradiate_intensity: null,
    last_update_time: null,
  };
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "grid-reporter-state-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("file mode stores a {client_id: state} map", () => {
  withTempDir((dir) => {
    const path = join(dir, "nested", "state.json");
    const store = storeAt(path);
    assert.equal(store.load("a"), null);

    store.save("a", state("a", true));
    store.save("b", state("b", false));

    assert.equal(store.load("a")?.grid_state, true);
    assert.equal(store.load("b")?.grid_state, false);
    const written = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(Object.keys(written).sort(), ["a", "b"]);
  });
});

test("directory mode stores one <client_id>.json per client", () => {
  withTempDir((dir) => {
    const path = join(dir, "state-dir");
    const store = storeAt(path);
    store.save("a", state("a", true));

    assert.equal(existsSync(join(path, "a.json")), true);
    assert.equal(store.load("a")?.grid_state, true);
    assert.equal(store.load("missing"), null);
  });
});

test("a corrupt file is treated as no previous state", () => {
  withTempDir((dir) => {
    const path = join(dir, "state.json");
    writeFileSync(path, "{broken");
    const store = storeAt(path);
    assert.equal(store.load("a"), null);
    // Saving over a corrupt file starts a fresh map.
    store.save("a", state("a", false));
    assert.equal(store.load("a")?.grid_state, false);
  });
});

test("health reports the configured path", () => {
  withTempDir((dir) => {
    const path = join(dir, "state.json");
    const store = storeAt(path);
    const health = store.health();
    assert.equal(health.status, "healthy");
    assert.equal(health.component, "state_store");
    assert.equal(health.details?.path, path);
  });
});
