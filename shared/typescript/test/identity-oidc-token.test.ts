import assert from "node:assert/strict";
import { sign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  createOidcAccessTokenVerifier,
  InvalidOidcAccessTokenError,
  OidcJwksUnavailableError,
} from "../src/identity/oidc-token.js";

const ISSUER = "https://identity.example.test";
const AUDIENCE = "processing";
const CLIENT_ID = "admin-bff";

function createSigningKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const publicJwk = publicKey.export({ format: "jwk" });
  return {
    privateKey,
    publicJwk: {
      ...publicJwk,
      alg: "RS256",
      kid: "identity-key-1",
      use: "sig",
    },
  };
}

function createToken(
  privateKey: KeyObject,
  claims: Record<string, unknown> = {},
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", kid: "identity-key-1", typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: ISSUER,
      aud: AUDIENCE,
      sub: "admin-user-1",
      client_id: CLIENT_ID,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      ...claims,
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput), privateKey);
  return `${signingInput}.${signature.toString("base64url")}`;
}

async function serveJwks(publicJwk: JsonWebKey & Record<string, unknown>) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    uri: `http://127.0.0.1:${port}/.well-known/jwks.json`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

function verifier(jwksUri: string) {
  return createOidcAccessTokenVerifier({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUri,
    clientId: CLIENT_ID,
  });
}

test("validates the issuer, audience, expiry, subject, and client", async () => {
  const keys = createSigningKeys();
  const jwks = await serveJwks(keys.publicJwk);
  try {
    const claims = await verifier(jwks.uri)(createToken(keys.privateKey));
    assert.equal(claims.sub, "admin-user-1");
    assert.equal(claims.client_id, CLIENT_ID);
  } finally {
    await jwks.close();
  }
});

test("supports a client-credentials token without an end-user subject", async () => {
  const keys = createSigningKeys();
  const jwks = await serveJwks(keys.publicJwk);
  try {
    const verify = createOidcAccessTokenVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      jwksUri: jwks.uri,
      clientId: CLIENT_ID,
      requireSubject: false,
    });
    const claims = await verify(
      createToken(keys.privateKey, { sub: undefined }),
    );
    assert.equal(claims.sub, undefined);
    assert.equal(claims.client_id, CLIENT_ID);
  } finally {
    await jwks.close();
  }
});

test("rejects wrong issuer, audience, expired tokens, and non-BFF clients", async () => {
  const keys = createSigningKeys();
  const jwks = await serveJwks(keys.publicJwk);
  const verify = verifier(jwks.uri);
  try {
    for (const claims of [
      { iss: "https://other.example.test" },
      { aud: "another-service" },
      { exp: Math.floor(Date.now() / 1000) - 1 },
      { client_id: "admin-ui" },
      { sub: "" },
    ]) {
      await assert.rejects(
        verify(createToken(keys.privateKey, claims)),
        InvalidOidcAccessTokenError,
      );
    }
  } finally {
    await jwks.close();
  }
});

test("uses cached JWKS for an already-known signing key during Identity outage", async () => {
  const keys = createSigningKeys();
  const jwks = await serveJwks(keys.publicJwk);
  const verify = verifier(jwks.uri);
  const token = createToken(keys.privateKey);

  try {
    assert.equal((await verify(token)).sub, "admin-user-1");
  } finally {
    await jwks.close();
  }

  assert.equal((await verify(token)).sub, "admin-user-1");
});

test("reports an unavailable JWKS endpoint separately from an invalid token", async () => {
  const keys = createSigningKeys();
  const jwks = await serveJwks(keys.publicJwk);
  const uri = jwks.uri;
  await jwks.close();

  await assert.rejects(
    verifier(uri)(createToken(keys.privateKey)),
    OidcJwksUnavailableError,
  );
});
