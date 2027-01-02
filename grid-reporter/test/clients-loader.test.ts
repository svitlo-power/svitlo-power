import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadClients } from "../src/clients/clients-loader.js";

const credentials = {
  base_url: "https://deye",
  app_id: "app",
  app_secret: "secret",
  email: "e@mail",
  password: "pw",
};

function entry(clientId: string, stationId: number) {
  return { client_id: clientId, station_id: stationId, deye: credentials };
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "grid-reporter-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("loads clients from a single file with a clients wrapper", () => {
  withTempDir((dir) => {
    const file = join(dir, "clients.json");
    writeFileSync(
      file,
      JSON.stringify({ clients: [entry("a", 1), entry("b", 2)] }),
    );
    const result = loadClients({ clientsPath: file, deyeBaseUrl: null });
    assert.deepEqual(
      result.clients.map((c) => c.clientId),
      ["a", "b"],
    );
    assert.deepEqual(result.errors, []);
  });
});

test("loads a bare array and a single-object file", () => {
  withTempDir((dir) => {
    const arrayFile = join(dir, "array.json");
    writeFileSync(arrayFile, JSON.stringify([entry("a", 1)]));
    const arrayResult = loadClients({
      clientsPath: arrayFile,
      deyeBaseUrl: null,
    });
    assert.equal(arrayResult.clients.length, 1);

    const singleFile = join(dir, "single.json");
    writeFileSync(singleFile, JSON.stringify(entry("solo", 9)));
    const singleResult = loadClients({
      clientsPath: singleFile,
      deyeBaseUrl: null,
    });
    assert.equal(singleResult.clients.length, 1);
    assert.equal(singleResult.clients[0].clientId, "solo");
  });
});

test("loads a directory of json files in sorted order", () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, "b.json"), JSON.stringify(entry("b", 2)));
    writeFileSync(join(dir, "a.json"), JSON.stringify(entry("a", 1)));
    writeFileSync(join(dir, "ignored.txt"), "not json");
    const result = loadClients({ clientsPath: dir, deyeBaseUrl: null });
    assert.deepEqual(
      result.clients.map((c) => c.clientId),
      ["a", "b"],
    );
  });
});

test("invalid entries are logged and skipped", () => {
  withTempDir((dir) => {
    const file = join(dir, "clients.json");
    writeFileSync(
      file,
      JSON.stringify([
        entry("good", 1),
        { client_id: "bad", station_id: 2 },
        { client_id: "alsoBad", station_id: "nope", deye: credentials },
      ]),
    );
    const result = loadClients({ clientsPath: file, deyeBaseUrl: null });
    assert.deepEqual(
      result.clients.map((c) => c.clientId),
      ["good"],
    );
    assert.equal(result.errors.length, 2);
  });
});

test("a missing clients file or corrupt json is non-fatal", () => {
  withTempDir((dir) => {
    const missing = loadClients({
      clientsPath: join(dir, "missing.json"),
      deyeBaseUrl: null,
    });
    assert.deepEqual(missing.clients, []);
    assert.equal(missing.warnings.length, 1);

    const corruptFile = join(dir, "corrupt.json");
    writeFileSync(corruptFile, "{not valid json");
    const corrupt = loadClients({
      clientsPath: corruptFile,
      deyeBaseUrl: null,
    });
    assert.deepEqual(corrupt.clients, []);
    assert.equal(corrupt.errors.length, 1);
  });
});

test("an empty directory loads zero clients without errors", () => {
  withTempDir((dir) => {
    mkdirSync(join(dir, "clients"));
    const result = loadClients({
      clientsPath: join(dir, "clients"),
      deyeBaseUrl: null,
    });
    assert.deepEqual(result.clients, []);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.errors, []);
  });
});
