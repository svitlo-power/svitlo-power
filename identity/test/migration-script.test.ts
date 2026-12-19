import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, it } from "node:test";

interface MigrationReport {
  dryRun: boolean;
  plannedWrites: { users: number; login_history: number };
  source: { users: number; login_history: number };
  verification?: { parity: { users: boolean; login_history: boolean } };
  schemaAnomalies: string[];
}

interface MigrationScriptContext {
  deterministicSubject(id: unknown): string;
  main(): Promise<void>;
  parseOptions(): {
    sourceDatabase: string;
    targetDatabase: string;
    dryRun: boolean;
    mode: string;
    checksum: string;
  };
  runMigration(
    source: FakeDatabase,
    target: FakeDatabase,
    options: { dryRun: boolean; mode: "backfill" | "delta"; checksum: "full" },
  ): Promise<MigrationReport>;
}

class FakeCollection {
  documents: Record<string, unknown>[];
  indexes: Array<{ key: Record<string, number>; options: object }> = [];
  private readonly database: FakeDatabase;
  private readonly name: string;

  constructor(
    database: FakeDatabase,
    name: string,
    documents: Record<string, unknown>[] = [],
  ) {
    this.database = database;
    this.name = name;
    this.documents = documents;
  }

  find() {
    let documents: Record<string, unknown>[] = [];
    let position = 0;
    return {
      sort: () => {
        documents = [...this.documents].sort((a, b) =>
          String(a._id).localeCompare(String(b._id)),
        );
        return {
          toArray: async () => {
            assert.notEqual(
              this.name,
              "login_history",
              "login_history should be streamed, not materialized",
            );
            return documents;
          },
          hasNext: async () => position < documents.length,
          next: async () => documents[position++],
        };
      },
    };
  }

  async createIndex(key: Record<string, number>, options: object) {
    this.indexes.push({ key, options });
    return "created";
  }

  async replaceOne(
    filter: { _id: unknown },
    document: Record<string, unknown>,
    options: { upsert: boolean },
  ) {
    const index = this.documents.findIndex((item) => item._id === filter._id);
    if (index >= 0) this.documents[index] = document;
    else if (options.upsert) this.documents.push(document);
  }

  async insertOne(document: Record<string, unknown>) {
    this.documents.push(document);
  }
}

class FakeDatabase {
  private readonly collections = new Map<string, FakeCollection>();
  private readonly timeSeries = new Set<string>();

  constructor(
    private readonly name: string,
    initial: Record<string, Record<string, unknown>[]> = {},
  ) {
    for (const [collection, documents] of Object.entries(initial)) {
      this.collections.set(
        collection,
        new FakeCollection(this, collection, documents),
      );
      if (collection === "login_history") this.timeSeries.add(collection);
    }
  }

  get users() {
    return this.collection("users");
  }

  get login_history() {
    return this.collection("login_history");
  }

  getName() {
    return this.name;
  }

  getCollectionNames() {
    return [...this.collections.keys()];
  }

  getCollectionInfos(filter: { name: string }) {
    return this.timeSeries.has(filter.name)
      ? [{ name: filter.name, options: { timeseries: {} } }]
      : [];
  }

  async createCollection(name: string) {
    this.collections.set(name, new FakeCollection(this, name));
    this.timeSeries.add(name);
  }

  collection(name: string) {
    let collection = this.collections.get(name);
    if (!collection) {
      collection = new FakeCollection(this, name);
      this.collections.set(name, collection);
    }
    return collection;
  }
}

function loadMigrationScript(
  database?: { getSiblingDB(name: string): FakeDatabase },
  printOutput: string[] = [],
): MigrationScriptContext {
  const script = readFileSync(
    new URL("../../scripts/migrate-identity-data.js", import.meta.url),
    "utf8",
  );
  const context = createContext({
    Date,
    TextEncoder,
    Uint8Array,
    DataView,
    ...(database ? { db: database } : {}),
    print: (value: string) => printOutput.push(value),
  });
  runInContext(script, context);
  return context as MigrationScriptContext;
}

function fixture() {
  const source = new FakeDatabase("svitlo_power", {
    users: [
      {
        _id: "user-1",
        name: "admin",
        password: "$2b$legacy-hash",
        is_active: true,
        api_key: null,
      },
    ],
    login_history: [
      {
        _id: "login-1",
        user_id: "user-1",
        login_time: new Date("2026-01-01T00:00:00.000Z"),
        ip_address: "127.0.0.1",
      },
    ],
  });
  const target = new FakeDatabase("svitlo_power_identity", {
    users: [],
    login_history: [],
  });
  return { source, target };
}

describe("identity mongosh migration script", () => {
  it("configures source and target databases by name", () => {
    const script = loadMigrationScript();
    const options = script.parseOptions();

    assert.equal(options.sourceDatabase, "svitlo_power");
    assert.equal(options.targetDatabase, "svitlo_power_identity");
    assert.equal(options.dryRun, true);
    assert.equal(options.mode, "backfill");
    assert.equal(options.checksum, "full");
  });

  it("selects both configured databases on the current mongosh connection", async () => {
    const { source, target } = fixture();
    const selectedDatabases: string[] = [];
    const output: string[] = [];
    const script = loadMigrationScript(
      {
        getSiblingDB(name) {
          selectedDatabases.push(name);
          if (name === "svitlo_power") return source;
          if (name === "svitlo_power_identity") return target;
          throw new Error(`Unexpected database: ${name}`);
        },
      },
      output,
    );

    await script.main();

    assert.deepEqual(selectedDatabases, [
      "svitlo_power",
      "svitlo_power_identity",
    ]);
    assert.match(output[0], /"dryRun": true/);
  });

  it("derives a stable UUIDv5 subject for each user ID", () => {
    const { deterministicSubject } = loadMigrationScript();
    const first = deterministicSubject("user-1");
    const digest = createHash("sha1")
      .update(Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex"))
      .update(JSON.stringify("user-1"))
      .digest();
    digest[6] = (digest[6] & 0x0f) | 0x50;
    digest[8] = (digest[8] & 0x3f) | 0x80;
    const expected = digest
      .subarray(0, 16)
      .toString("hex")
      .replace(
        /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
        (_match, a, b, c, d, e) => `${a}-${b}-${c}-${d}-${e}`,
      );
    assert.equal(first, deterministicSubject("user-1"));
    assert.notEqual(first, deterministicSubject("user-2"));
    assert.equal(first, expected);
    assert.match(
      first,
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("dry-run reports planned writes without changing the target", async () => {
    const script = loadMigrationScript();
    const { source, target } = fixture();
    const report = await script.runMigration(source, target, {
      dryRun: true,
      mode: "backfill",
      checksum: "full",
    });

    assert.equal(report.plannedWrites.users, 1);
    assert.equal(report.plannedWrites.login_history, 1);
    assert.equal(report.source.users, 1);
    assert.equal(report.source.login_history, 1);
    assert.equal(target.users.documents.length, 0);
    assert.equal(target.login_history.documents.length, 0);
    assert.equal(target.users.indexes.length, 0);
  });

  it("preserves IDs, creates indexes, and safely reconciles repeat delta runs", async () => {
    const script = loadMigrationScript();
    const { source, target } = fixture();
    const first = await script.runMigration(source, target, {
      dryRun: false,
      mode: "backfill",
      checksum: "full",
    });
    const subject = script.deterministicSubject("user-1");

    assert.equal(target.users.documents[0]._id, "user-1");
    assert.equal(target.users.documents[0].sub, subject);
    assert.equal(target.users.documents[0].password, "$2b$legacy-hash");
    assert.equal(target.login_history.documents[0]._id, "login-1");
    assert.equal(first.verification?.parity.users, true);
    assert.equal(first.verification?.parity.login_history, true);
    assert.equal(target.users.indexes.length, 4);
    assert.equal(target.login_history.indexes.length, 1);

    source.users.documents[0].name = "admin-updated";
    source.login_history.documents.push({
      _id: "login-2",
      user_id: "user-1",
      login_time: new Date("2026-01-02T00:00:00.000Z"),
      ip_address: null,
    });
    const second = await script.runMigration(source, target, {
      dryRun: false,
      mode: "delta",
      checksum: "full",
    });

    assert.equal(target.users.documents[0].name, "admin-updated");
    assert.equal(target.login_history.documents.length, 2);
    assert.equal(target.login_history.documents[1]._id, "login-2");
    assert.equal(second.verification?.parity.users, true);
    assert.equal(second.verification?.parity.login_history, true);

    const repeat = await script.runMigration(source, target, {
      dryRun: false,
      mode: "delta",
      checksum: "full",
    });
    assert.equal(repeat.plannedWrites.users, 0);
    assert.equal(repeat.plannedWrites.login_history, 0);
    assert.equal(target.login_history.documents.length, 2);
  });

  it("rejects duplicate source names before writing", async () => {
    const script = loadMigrationScript();
    const { source, target } = fixture();
    source.users.documents.push({
      _id: "user-2",
      name: "admin",
      password: null,
    });

    await assert.rejects(
      script.runMigration(source, target, {
        dryRun: false,
        mode: "backfill",
        checksum: "full",
      }),
      /Migration preflight failed/,
    );
    assert.equal(target.users.documents.length, 0);
    assert.equal(target.users.indexes.length, 0);
  });
});
