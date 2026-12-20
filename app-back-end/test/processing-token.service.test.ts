import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ProcessingTokenError,
  ProcessingTokenService,
} from "../src/infrastructure/internal-api/processing-token.service.js";

function config(
  overrides: Partial<
    ConstructorParameters<typeof ProcessingTokenService>[0]
  > = {},
) {
  return {
    appBackendOidcEnabled: true,
    internalApiToken: "legacy-token",
    identityApiUrl: "http://identity",
    identityAppBackendClientSecret: "client-secret",
    identityTokenTimeoutMs: 100,
    ...overrides,
  };
}

test("legacy mode keeps using the shared token without calling Identity", async () => {
  const service = new ProcessingTokenService(
    config({ appBackendOidcEnabled: false }),
    async () => {
      throw new Error("Identity should not be called");
    },
  );
  assert.equal(await service.getAccessToken(), "legacy-token");

  const missingCredential = new ProcessingTokenService(
    config({ appBackendOidcEnabled: false, internalApiToken: "" }),
  );
  await assert.rejects(
    missingCredential.getAccessToken(),
    ProcessingTokenError,
  );
});

test("client-credentials tokens are cached and refreshed before expiry", async () => {
  let now = 1_000;
  let requests = 0;
  const observed: RequestInit[] = [];
  const service = new ProcessingTokenService(
    config(),
    async (_url, init) => {
      requests += 1;
      observed.push(init ?? {});
      return Response.json({
        access_token: `access-${requests}`,
        token_type: "Bearer",
        expires_in: 10,
      });
    },
    () => now,
  );

  assert.equal(await service.getAccessToken(), "access-1");
  assert.equal(await service.getAccessToken(), "access-1");
  assert.equal(requests, 1);
  assert.equal(observed[0].method, "POST");
  assert.equal(
    new Headers(observed[0].headers).get("authorization"),
    `Basic ${Buffer.from("app-back-end:client-secret").toString("base64")}`,
  );
  assert.deepEqual(
    Object.fromEntries(new URLSearchParams(String(observed[0].body))),
    {
      grant_type: "client_credentials",
      resource: "urn:svitlo-power:processing",
      scope: "app-backend:processing",
    },
  );

  now += 9_000;
  assert.equal(await service.getAccessToken(), "access-2");
  assert.equal(requests, 2);
});

test("concurrent token requests share one Identity exchange", async () => {
  let requests = 0;
  let resolveResponse: ((response: Response) => void) | undefined;
  const service = new ProcessingTokenService(config(), () => {
    requests += 1;
    return new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
  });

  const first = service.getAccessToken();
  const second = service.getAccessToken();
  assert.equal(requests, 1);
  resolveResponse?.(
    Response.json({
      access_token: "shared-access",
      token_type: "Bearer",
      expires_in: 300,
    }),
  );
  assert.deepEqual(await Promise.all([first, second]), [
    "shared-access",
    "shared-access",
  ]);
});

test("token endpoint failures and timeouts surface without falling back", async () => {
  const rejected = new ProcessingTokenService(config(), async () =>
    Response.json({ error: "invalid_client" }, { status: 401 }),
  );
  await assert.rejects(rejected.getAccessToken(), /HTTP 401/);

  const timedOut = new ProcessingTokenService(
    config({ identityTokenTimeoutMs: 5 }),
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        );
      }),
  );
  await assert.rejects(timedOut.getAccessToken(), /timed out/);
});
