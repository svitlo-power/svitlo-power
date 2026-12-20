import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ExecutionContext,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  APP_BACKEND_OIDC_CLIENT_ID,
  APP_BACKEND_PROCESSING_SCOPE,
} from "@svitlo-power/shared-typescript";
import { test } from "node:test";
import { InternalTokenGuard } from "../src/http/internal-token.guard.js";

const TOKEN = "shared-internal-token";
const ISSUER = "https://identity.example.test";

function contextFor(
  path: string,
  authorization?: string,
  headers: Record<string, string> = {},
) {
  const requestHeaders: Record<string, string> = {
    ...(authorization ? { authorization } : {}),
    ...Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    ),
  };
  const request = {
    path,
    headers: requestHeaders,
    header: (name: string) => requestHeaders[name.toLowerCase()],
  };
  return {
    request,
    context: {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext,
  };
}

function guard(
  token = TOKEN,
  options: Record<string, unknown> = {},
): InternalTokenGuard {
  return new InternalTokenGuard({
    internalApiToken: token,
    adminUiOidcEnabled: false,
    ...options,
  } as never);
}

function createOidcToken(
  privateKey: KeyObject,
  claims: Record<string, unknown> = {},
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", kid: "identity-key-1", typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: ISSUER,
      aud: "processing",
      sub: "admin-user-1",
      client_id: "admin-bff",
      scope: "domain:read domain:write",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      ...claims,
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput), privateKey);
  return `${signingInput}.${signature.toString("base64url")}`;
}

async function serveJwks(publicKey: KeyObject) {
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    alg: "RS256",
    kid: "identity-key-1",
    use: "sig",
  };
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

test("liveness and readiness stay public", async () => {
  const instance = guard();
  assert.equal(
    await instance.canActivate(contextFor("/health/live").context),
    true,
  );
  assert.equal(
    await instance.canActivate(contextFor("/health/ready").context),
    true,
  );
});

test("a valid service bearer token is accepted", async () => {
  const instance = guard();
  assert.equal(
    await instance.canActivate(
      contextFor("/internal/v1/snapshots/refresh", `Bearer ${TOKEN}`).context,
    ),
    true,
  );
});

test("a missing or malformed Authorization header is rejected", async () => {
  const instance = guard();
  for (const header of [undefined, "", "Bearer", "Bearer ", "Basic abc"]) {
    await assert.rejects(
      instance.canActivate(
        contextFor("/internal/v1/snapshots/refresh", header).context,
      ),
      UnauthorizedException,
    );
  }
});

test("a wrong service token is rejected", async () => {
  const instance = guard();
  await assert.rejects(
    instance.canActivate(
      contextFor("/internal/v1/snapshots/refresh", "Bearer nope").context,
    ),
    UnauthorizedException,
  );
});

test("an unconfigured token refuses rather than allowing access", async () => {
  const instance = guard("");
  await assert.rejects(
    instance.canActivate(
      contextFor("/internal/v1/snapshots/refresh", "Bearer anything").context,
    ),
    /not configured/,
  );
});

test("valid delegated tokens require service identity and attribute mutations to sub", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwks = await serveJwks(publicKey);
  try {
    const request = contextFor(
      "/internal/v1/buildings",
      `Bearer ${createOidcToken(privateKey)}`,
      { "X-Internal-Token": TOKEN, "X-Actor-Sub": "untrusted-header" },
    );
    const instance = guard(TOKEN, {
      adminUiOidcEnabled: true,
      identityIssuer: ISSUER,
      identityApiUrl: jwks.baseUrl,
      processingAudience: "processing",
    });

    assert.equal(await instance.canActivate(request.context), true);
    assert.equal(request.request.headers["x-actor-sub"], "admin-user-1");
  } finally {
    await jwks.close();
  }
});

test("delegated token validation rejects expired, wrong-audience, and wrong-issuer tokens", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwks = await serveJwks(publicKey);
  const instance = guard(TOKEN, {
    adminUiOidcEnabled: true,
    identityIssuer: ISSUER,
    identityApiUrl: jwks.baseUrl,
    processingAudience: "processing",
  });
  try {
    for (const claims of [
      { exp: Math.floor(Date.now() / 1000) - 1 },
      { aud: "other-service" },
      { iss: "https://other.example.test" },
    ]) {
      await assert.rejects(
        instance.canActivate(
          contextFor(
            "/internal/v1/buildings",
            `Bearer ${createOidcToken(privateKey, claims)}`,
            { "X-Internal-Token": TOKEN },
          ).context,
        ),
        UnauthorizedException,
      );
    }
  } finally {
    await jwks.close();
  }
});

test("a delegated token without the service credential is rejected", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const instance = guard(TOKEN, { adminUiOidcEnabled: true });

  await assert.rejects(
    instance.canActivate(
      contextFor(
        "/internal/v1/buildings",
        `Bearer ${createOidcToken(privateKey)}`,
      ).context,
    ),
    UnauthorizedException,
  );
});

test("a valid app-back-end service token needs no user subject or legacy token", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwks = await serveJwks(publicKey);
  const request = contextFor(
    "/internal/v1/snapshots/refresh",
    `Bearer ${createOidcToken(privateKey, {
      sub: undefined,
      client_id: APP_BACKEND_OIDC_CLIENT_ID,
      scope: APP_BACKEND_PROCESSING_SCOPE,
    })}`,
  );
  const instance = guard("", {
    appBackendOidcEnabled: true,
    identityIssuer: ISSUER,
    identityApiUrl: jwks.baseUrl,
    processingAudience: "processing",
  });

  try {
    assert.equal(await instance.canActivate(request.context), true);
    assert.equal(request.request.headers["x-actor-sub"], undefined);
  } finally {
    await jwks.close();
  }
});

test("app-back-end service tokens reject wrong client and missing scope", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwks = await serveJwks(publicKey);
  const instance = guard(TOKEN, {
    appBackendOidcEnabled: true,
    identityIssuer: ISSUER,
    identityApiUrl: jwks.baseUrl,
    processingAudience: "processing",
  });

  try {
    for (const claims of [
      { client_id: "admin-bff", sub: undefined },
      { scope: "domain:read", sub: undefined },
      {
        scope: `${APP_BACKEND_PROCESSING_SCOPE} domain:write`,
        sub: undefined,
      },
      { exp: Math.floor(Date.now() / 1000) - 1, sub: undefined },
      { iss: "https://other.example.test", sub: undefined },
      { aud: "another-service", sub: undefined },
    ]) {
      await assert.rejects(
        instance.canActivate(
          contextFor(
            "/internal/v1/snapshots/refresh",
            `Bearer ${createOidcToken(privateKey, {
              client_id: APP_BACKEND_OIDC_CLIENT_ID,
              scope: APP_BACKEND_PROCESSING_SCOPE,
              ...claims,
            })}`,
          ).context,
        ),
        UnauthorizedException,
      );
    }
  } finally {
    await jwks.close();
  }
});

test("Identity JWKS outage is reported as unavailable", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const instance = guard(TOKEN, {
    adminUiOidcEnabled: true,
    identityIssuer: ISSUER,
    identityApiUrl: "http://127.0.0.1:1",
    processingAudience: "processing",
  });

  await assert.rejects(
    instance.canActivate(
      contextFor(
        "/internal/v1/buildings",
        `Bearer ${createOidcToken(privateKey)}`,
        { "X-Internal-Token": TOKEN },
      ).context,
    ),
    ServiceUnavailableException,
  );
});
