import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createReporterJwt,
  generateApiToken,
} from "../src/http/reporter-token.js";

/**
 * Shape pinning for reporter credentials (#218): the API-key alphabet and
 * length mirror Python's `generate_api_token` (64 chars over
 * ascii_letters + digits + `-_`), and the JWT header segment is pinned to
 * the exact bytes PyJWT emits (`{"alg":"HS256","typ":"JWT"}`), so a drift
 * in either direction fails here instead of at the Python verifier.
 */

test("generateApiToken mints 64 chars from the legacy alphabet", () => {
  for (let i = 0; i < 20; i += 1) {
    const token = generateApiToken();
    assert.equal(token.length, 64);
    assert.match(token, /^[A-Za-z0-9_-]{64}$/);
  }
});

test("createReporterJwt header segment matches PyJWT byte-for-byte", () => {
  const token = createReporterJwt("alice", "test-secret-key");
  const [header] = token.split(".");
  // base64url({"alg":"HS256","typ":"JWT"}) — verified against PyJWT output.
  assert.equal(header, "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
});
