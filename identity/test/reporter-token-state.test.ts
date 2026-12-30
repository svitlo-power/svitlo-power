import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isLegacyReporterToken } from "../src/oidc/reporter-token-state.js";

function tokenWithHeader(header: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(header)).toString("base64url");
  return `${encoded}.payload.signature`;
}

describe("reporter token state", () => {
  it("identifies the legacy HS256 reporter token", () => {
    assert.equal(
      isLegacyReporterToken(tokenWithHeader({ alg: "HS256", typ: "JWT" })),
      true,
    );
  });

  it("does not flag Identity RS256 reporter tokens", () => {
    assert.equal(
      isLegacyReporterToken(tokenWithHeader({ alg: "RS256", typ: "at+jwt" })),
      false,
    );
  });

  it("treats missing or non-JWT values as not legacy", () => {
    assert.equal(isLegacyReporterToken(null), false);
    assert.equal(isLegacyReporterToken("random-api-key"), false);
    assert.equal(isLegacyReporterToken("not-base64.xxx.yyy"), false);
  });
});
