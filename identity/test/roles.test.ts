import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeRoles,
  rolesFromLegacyFlags,
  rolesFromIsReporter,
} from "../src/roles.js";

describe("Identity roles", () => {
  it("maps the legacy is_reporter flag to roles", () => {
    assert.deepEqual(rolesFromLegacyFlags({ isReporter: false }), ["admin"]);
    assert.deepEqual(rolesFromLegacyFlags({ isReporter: true }), ["reporter"]);
    assert.deepEqual(rolesFromLegacyFlags({}), ["admin"]);
  });

  it("preserves both roles in a stored role list", () => {
    assert.deepEqual(normalizeRoles(["admin", "reporter"]), [
      "admin",
      "reporter",
    ]);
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
