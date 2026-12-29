import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeRoles,
  rolesFromLegacyFlags,
  rolesFromIsReporter,
} from "../src/roles.js";

describe("Identity roles", () => {
  it("maps legacy is_admin and is_reporter flags to roles", () => {
    assert.deepEqual(
      rolesFromLegacyFlags({ isAdmin: true, isReporter: false }),
      ["admin"],
    );
    assert.deepEqual(
      rolesFromLegacyFlags({ isAdmin: false, isReporter: true }),
      ["reporter"],
    );
  });

  it("preserves both roles when both legacy flags are set", () => {
    assert.deepEqual(
      rolesFromLegacyFlags({ isAdmin: true, isReporter: true }),
      ["admin", "reporter"],
    );
  });

  it("maps the binary admin UI reporter flag", () => {
    assert.deepEqual(rolesFromIsReporter(true), ["reporter"]);
    assert.deepEqual(rolesFromIsReporter(false), ["admin"]);
  });

  it("normalizes stored role lists and removes duplicates", () => {
    assert.deepEqual(
      normalizeRoles(["reporter", "admin", "reporter", "unknown", 1]),
      ["reporter", "admin"],
    );
    assert.deepEqual(normalizeRoles("admin"), []);
  });
});
