import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { describe, it } from "node:test";
import type { AdapterPayload } from "oidc-provider";
import { identityConfig } from "../src/config/identity.config.js";
import {
  APP_BACKEND_OIDC_CLIENT_ID,
  APP_BACKEND_PROCESSING_SCOPE,
} from "@svitlo-power/shared-typescript";
import {
  buildClients,
  TOKEN_EXCHANGE_GRANT_TYPE,
} from "../src/oidc/clients.js";
import { loadJwks } from "../src/oidc/jwks.js";
import {
  createMongoOidcAdapter,
  type OidcPayloadStore,
} from "../src/oidc/mongo-oidc.adapter.js";
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from "../src/oidc/password.js";

function createInMemoryStore(): OidcPayloadStore {
  const rows = new Map<
    string,
    {
      model: string;
      id: string;
      payload: AdapterPayload;
      grantId: string | null;
      userCode: string | null;
      uid: string | null;
      expiresAt: Date | null;
    }
  >();
  const key = (model: string, id: string) => `${model}:${id}`;
  const unwrap = (row?: {
    payload: AdapterPayload;
    expiresAt: Date | null;
  }) => {
    if (!row) return undefined;
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now())
      return undefined;
    return structuredClone(row.payload);
  };

  return {
    async upsert(model, id, payload, expiresAt) {
      rows.set(key(model, id), {
        model,
        id,
        payload: structuredClone(payload),
        grantId: typeof payload.grantId === "string" ? payload.grantId : null,
        userCode:
          typeof payload.userCode === "string" ? payload.userCode : null,
        uid: typeof payload.uid === "string" ? payload.uid : null,
        expiresAt,
      });
    },
    async find(model, id) {
      return unwrap(rows.get(key(model, id)));
    },
    async findByUserCode(model, userCode) {
      for (const row of rows.values()) {
        if (row.model === model && row.userCode === userCode) {
          return unwrap(row);
        }
      }
      return undefined;
    },
    async findByUid(model, uid) {
      for (const row of rows.values()) {
        if (row.model === model && row.uid === uid) {
          return unwrap(row);
        }
      }
      return undefined;
    },
    async consume(model, id) {
      const row = rows.get(key(model, id));
      if (row) {
        row.payload.consumed = Math.floor(Date.now() / 1000);
      }
    },
    async destroy(model, id) {
      rows.delete(key(model, id));
    },
    async revokeByGrantId(grantId) {
      for (const [k, row] of rows.entries()) {
        if (row.grantId === grantId) rows.delete(k);
      }
    },
  };
}

describe("OIDC client registry", () => {
  it("registers a confidential app-back-end service client without public/mobile clients", () => {
    const clients = buildClients(identityConfig());
    const ids = clients.map((c) => c.client_id);
    assert.deepEqual(ids, [
      "admin-ui",
      "admin-bff",
      APP_BACKEND_OIDC_CLIENT_ID,
      "processing",
    ]);

    const adminUi = clients.find((c) => c.client_id === "admin-ui")!;
    assert.equal(adminUi.token_endpoint_auth_method, "none");
    assert.deepEqual(adminUi.grant_types, [
      "authorization_code",
      "refresh_token",
    ]);
    assert.deepEqual(adminUi.response_types, ["code"]);

    const adminBff = clients.find((c) => c.client_id === "admin-bff")!;
    assert.equal(adminBff.token_endpoint_auth_method, "client_secret_basic");
    assert.deepEqual(adminBff.grant_types, [
      "authorization_code",
      "refresh_token",
      TOKEN_EXCHANGE_GRANT_TYPE,
      "client_credentials",
    ]);
    assert.deepEqual(adminBff.response_types, ["code"]);
    assert.deepEqual(
      adminBff.redirect_uris,
      identityConfig().adminUiRedirectUris,
    );
    assert.ok(adminBff.scope?.split(" ").includes("offline_access"));

    const appBackend = clients.find(
      (c) => c.client_id === APP_BACKEND_OIDC_CLIENT_ID,
    )!;
    assert.equal(appBackend.token_endpoint_auth_method, "client_secret_basic");
    assert.deepEqual(appBackend.grant_types, ["client_credentials"]);
    assert.equal(appBackend.scope, APP_BACKEND_PROCESSING_SCOPE);
    assert.deepEqual(appBackend.redirect_uris, []);

    const processing = clients.find((c) => c.client_id === "processing")!;
    assert.equal(processing.token_endpoint_auth_method, "client_secret_basic");
    assert.deepEqual(processing.grant_types, ["client_credentials"]);
  });
});

describe("JWKS loader", () => {
  it("generates a valid RS256 keypair in non-production when unset", async () => {
    const jwks = await loadJwks("", false);
    assert.equal(jwks.keys.length, 1);
    assert.equal(jwks.keys[0].kty, "RSA");
    assert.equal(jwks.keys[0].alg, "RS256");
  });

  it("refuses to start without IDENTITY_JWKS_JSON in production", async () => {
    await assert.rejects(
      () => loadJwks("", true),
      /IDENTITY_JWKS_JSON is required/,
    );
  });

  it("rejects empty keys array", async () => {
    await assert.rejects(
      () => loadJwks('{"keys":[]}', false),
      /non-empty keys array/,
    );
  });
});

describe("MongoOidcAdapter", () => {
  it("supports upsert, find, findByUid, findByUserCode, consume, destroy, and revokeByGrantId", async () => {
    const store = createInMemoryStore();
    const AdapterClass = createMongoOidcAdapter(store);
    const sessions = new AdapterClass("Session");
    const tokens = new AdapterClass("AccessToken");

    await sessions.upsert(
      "s1",
      { jti: "s1", uid: "uid-1", userCode: "code-1", grantId: "g1" },
      60,
    );
    await tokens.upsert("t1", { jti: "t1", grantId: "g1" }, 60);

    assert.equal((await sessions.find("s1"))?.jti, "s1");
    assert.equal((await sessions.findByUid("uid-1"))?.jti, "s1");
    assert.equal((await sessions.findByUserCode("code-1"))?.jti, "s1");

    await sessions.consume("s1");
    assert.equal(typeof (await sessions.find("s1"))?.consumed, "number");

    await tokens.revokeByGrantId("g1");
    assert.equal(await sessions.find("s1"), undefined);
    assert.equal(await tokens.find("t1"), undefined);

    await tokens.upsert("t2", { jti: "t2" }, 60);
    await tokens.destroy("t2");
    assert.equal(await tokens.find("t2"), undefined);
  });
});

describe("password helper", () => {
  it("hashes new passwords with Argon2id", async () => {
    const hash = await hashPassword("super-secret-pw");
    assert.match(hash, /^\$argon2id\$/);
    assert.equal(needsPasswordRehash(hash), false);
    assert.equal(await verifyPassword("super-secret-pw", hash), true);
    assert.equal(await verifyPassword("wrong-pw", hash), false);
    assert.equal(await verifyPassword("", hash), false);
  });

  it("verifies migrated bcrypt hashes and marks them for rehash", async () => {
    const migratedHash = await bcrypt.hash("legacy-password", 4);
    assert.equal(await verifyPassword("legacy-password", migratedHash), true);
    assert.equal(await verifyPassword("wrong-password", migratedHash), false);
    assert.equal(needsPasswordRehash(migratedHash), true);
  });
});
