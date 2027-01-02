import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientConfig } from "../src/clients/client-config.js";
import { ExtDataClient } from "../src/reporting/ext-data.client.js";

function client(overrides: Partial<ClientConfig> = {}): ClientConfig {
  return {
    clientId: "c1",
    stationId: 1,
    deye: {
      baseUrl: "http://deye",
      appId: "a",
      appSecret: "s",
      email: "e",
      password: "p",
    },
    pollInterval: null,
    extDataUrl: null,
    extDataToken: null,
    ...overrides,
  };
}

function extClient(overrides: Record<string, unknown> = {}): ExtDataClient {
  return new ExtDataClient({
    extDataUrl: "http://global/ext-data",
    extDataToken: "globalToken",
    httpTimeout: 5,
    ...overrides,
  } as any);
}

function installFetch(
  instance: ExtDataClient,
  impl: typeof fetch,
): typeof fetch {
  const original = (instance as any).fetchImpl;
  (instance as any).fetchImpl = impl;
  return original;
}

const payload = { grid_power: { state: true } };

test("per-client url and token override the global ones", async () => {
  const instance = extClient();
  let captured: { url?: string; init?: RequestInit } = {};
  installFetch(instance, async (url, init) => {
    captured = { url: String(url), init };
    return { status: 200, text: async () => "" } as unknown as Response;
  });

  const sent = await instance.send(
    client({ extDataUrl: "http://client/ext", extDataToken: "clientToken" }),
    payload,
  );
  assert.equal(sent, true);
  assert.equal(captured.url, "http://client/ext");
  const headers = captured.init?.headers as Record<string, string>;
  assert.equal(headers["Authorization"], "Bearer clientToken");
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(
    captured.init?.body,
    JSON.stringify({ grid_power: { state: true } }),
  );
});

test("global url and token are used when the client has none", async () => {
  const instance = extClient();
  let captured: { url?: string; init?: RequestInit } = {};
  installFetch(instance, async (url, init) => {
    captured = { url: String(url), init };
    return { status: 200, text: async () => "" } as unknown as Response;
  });

  await instance.send(client(), payload);
  assert.equal(captured.url, "http://global/ext-data");
  const headers = captured.init?.headers as Record<string, string>;
  assert.equal(headers["Authorization"], "Bearer globalToken");
});

test("an already-prefixed Bearer token is sent unchanged", async () => {
  const instance = extClient();
  let auth: string | undefined;
  installFetch(instance, async (_url, init) => {
    auth = (init?.headers as Record<string, string>)["Authorization"];
    return { status: 200, text: async () => "" } as unknown as Response;
  });

  await instance.send(client({ extDataToken: "Bearer prewrapped" }), payload);
  assert.equal(auth, "Bearer prewrapped");
});

test("no token means no Authorization header", async () => {
  const instance = extClient({ extDataToken: "" });
  let headers: Record<string, string> = {};
  installFetch(instance, async (_url, init) => {
    headers = init?.headers as Record<string, string>;
    return { status: 200, text: async () => "" } as unknown as Response;
  });

  await instance.send(client(), payload);
  assert.equal(headers["Authorization"], undefined);
});

test("missing url skips without calling fetch", async () => {
  const instance = extClient({ extDataUrl: "" });
  let called = false;
  installFetch(instance, async () => {
    called = true;
    return { status: 200, text: async () => "" } as unknown as Response;
  });

  assert.equal(await instance.send(client(), payload), false);
  assert.equal(called, false);
});

test("a >= 400 response is a failure", async () => {
  const instance = extClient();
  installFetch(instance, async () => {
    return {
      status: 400,
      text: async () => "bad request",
    } as unknown as Response;
  });
  assert.equal(await instance.send(client(), payload), false);
});

test("a network error is a failure", async () => {
  const instance = extClient();
  installFetch(instance, async () => {
    throw new Error("connection refused");
  });
  assert.equal(await instance.send(client(), payload), false);
});
