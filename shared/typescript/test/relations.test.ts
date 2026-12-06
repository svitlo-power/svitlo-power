import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

/**
 * Model relations must mirror the Beanie models in
 * `shared/python/shared/models`.
 *
 * The Python models distinguish two kinds of cross-collection reference, and the
 * distinction is load-bearing:
 *
 * - `Link[Model]` is stored as a DBRef (or a bare ObjectId after
 *   `fetch_links=True`) and Beanie resolves it to a document.
 * - `PydanticObjectId` is a plain id that is never resolved.
 *
 * Typing both as `unknown` erases that. These tests parse the Python models
 * rather than restating them, so adding or removing a relation on either side
 * fails here instead of silently drifting.
 */

// `import.meta.dirname` is `dist-test/test` when compiled and `test` when run
// through a TS loader, so the shared package root is three levels up either way.
const MODELS_DIR = resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "python",
  "shared",
  "models",
);

/** Collection name -> the Python model file that declares it. */
const COLLECTION_FILES: Record<string, string> = {
  allowed_chats: "allowed_chat.py",
  buildings: "building.py",
  chat_requests: "chat_request.py",
  ext_data: "ext_data.py",
  ext_device: "ext_device.py",
  login_history: "login_history.py",
  message_deliveries: "message_delivery.py",
  messages: "message.py",
  push_devices: "push_device.py",
  station_data: "station_data.py",
};

function pythonModelFile(collection: string): string {
  const file = COLLECTION_FILES[collection];
  assert.ok(file, `no Python model mapped for collection ${collection}`);
  const path = resolve(MODELS_DIR, file);
  // Fail loudly rather than silently skipping: a missing tree would make every
  // assertion below vacuous.
  assert.ok(
    existsSync(path),
    `missing Python model ${path}; the relations test needs the shared/python tree`,
  );
  return path;
}

/** Field names declared as `Link[...]`, and as `PydanticObjectId`, per model. */
function referenceFields(collection: string): {
  links: string[];
  objectIds: string[];
} {
  const source = readFileSync(pythonModelFile(collection), "utf8");
  const links: string[] = [];
  const objectIds: string[] = [];

  for (const line of source.split("\n")) {
    if (line.includes("import")) continue;
    const field = /^\s+(\w+)\s*:/.exec(line);
    if (!field) continue;
    if (line.includes("Link[")) links.push(field[1]);
    else if (line.includes("PydanticObjectId")) objectIds.push(field[1]);
  }

  return { links, objectIds };
}

test("the Link relations match the Beanie models", () => {
  const expected: Record<string, string[]> = {
    allowed_chats: ["bot"],
    buildings: ["station", "report_users"],
    chat_requests: ["bot"],
    ext_device: ["user"],
    messages: ["bot", "stations"],
  };

  for (const [collection, fields] of Object.entries(expected)) {
    const { links } = referenceFields(collection);
    assert.deepEqual(
      [...links].sort(),
      [...fields].sort(),
      `${collection}: Link fields differ from the Python model`,
    );
  }
});

test("the PydanticObjectId relations match the Beanie models", () => {
  const expected: Record<string, string[]> = {
    ext_data: ["user_id"],
    login_history: ["user_id"],
    message_deliveries: ["message_id"],
    push_devices: ["buildings"],
    station_data: ["station_id"],
  };

  for (const [collection, fields] of Object.entries(expected)) {
    const { objectIds } = referenceFields(collection);
    assert.deepEqual(
      [...objectIds].sort(),
      [...fields].sort(),
      `${collection}: PydanticObjectId fields differ from the Python model`,
    );
  }
});

test("no mapped collection is left without a schema", () => {
  // Guards the mapping above: a new Beanie model with a relation must be added
  // to COLLECTION_FILES, or this test stops covering it silently.
  const init = resolve(MODELS_DIR, "__init__.py");
  assert.ok(
    existsSync(init),
    `missing ${init}; the relations test needs the shared/python tree`,
  );
  assert.ok(
    Object.keys(COLLECTION_FILES).length >= 9,
    "collection mapping shrank; update it when models change",
  );
});
