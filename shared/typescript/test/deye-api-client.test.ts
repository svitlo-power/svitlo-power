import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import {
  BaseDeyeClient,
  type DeyeCredentials,
} from "../src/deye-api/client.js";

const creds: DeyeCredentials = {
  baseUrl: "http://test.com",
  appId: "app1",
  appSecret: "secret",
  email: "test@test.com",
  password: "pass",
};

function mockResponse(status: number, json: unknown): Response {
  return {
    status,
    ok: status < 400,
    json: async () => json,
    headers: new Headers(),
  } as unknown as Response;
}

const originalFetch = globalThis.fetch;

function installFetch(fetchImpl: typeof globalThis.fetch): void {
  globalThis.fetch = fetchImpl;
}

function uninstallFetch(): void {
  globalThis.fetch = originalFetch;
}

test("credentials store all fields", () => {
  assert.equal(creds.baseUrl, "http://test.com");
  assert.equal(creds.appId, "app1");
  assert.equal(creds.appSecret, "secret");
  assert.equal(creds.email, "test@test.com");
  assert.equal(creds.password, "pass");
});

test("init fetches the token and stores it", async () => {
  const client = new BaseDeyeClient(creds) as unknown as {
    _token: string | null;
    init: () => Promise<void>;
  };
  installFetch(async () => mockResponse(200, { accessToken: "token123" }));
  try {
    await client.init();
    assert.equal(client._token, "token123");
  } finally {
    uninstallFetch();
  }
});

test("get token hashes the password with SHA-256", async () => {
  let sentBody: string | undefined;
  installFetch(async (_input: RequestInfo | URL, init?: RequestInit) => {
    sentBody = init?.body as string;
    return mockResponse(200, { accessToken: "token123" });
  });
  try {
    const client = new BaseDeyeClient(creds);
    await client.init();
    const expectedHash = createHash("sha256")
      .update("pass", "utf8")
      .digest("hex");
    assert.ok(sentBody !== undefined);
    const payload = JSON.parse(sentBody!);
    assert.equal(payload.password, expectedHash);
    assert.equal(payload.appSecret, "secret");
    assert.equal(payload.email, "test@test.com");
    assert.equal(payload.companyId, "0");
  } finally {
    uninstallFetch();
  }
});

test("request uses the stored token as Bearer", async () => {
  let sentAuth: string | undefined;
  installFetch(async (_input: RequestInfo | URL, init?: RequestInit) => {
    sentAuth = (init?.headers as Record<string, string>)?.Authorization;
    return mockResponse(200, { success: true });
  });
  try {
    const client = new BaseDeyeClient(creds) as unknown as {
      _token: string | null;
      request: (
        m: string,
        e: string,
        p: Record<string, unknown>,
      ) => Promise<Record<string, unknown> | null>;
    };
    client._token = "token123";
    await client.request("POST", "/endpoint", { key: "value" });
    assert.equal(sentAuth, "Bearer token123");
  } finally {
    uninstallFetch();
  }
});

test("request with no token refreshes first", async () => {
  let refreshed = false;
  installFetch(async () => mockResponse(200, { success: true }));
  try {
    const client = new BaseDeyeClient(creds) as unknown as {
      _token: string | null;
      refreshToken: () => Promise<void>;
      request: (
        m: string,
        e: string,
        p: Record<string, unknown>,
      ) => Promise<Record<string, unknown> | null>;
    };
    client.refreshToken = async () => {
      refreshed = true;
      client._token = "refreshed";
    };
    await client.request("POST", "/endpoint", {});
    assert.equal(refreshed, true);
  } finally {
    uninstallFetch();
  }
});

test("request retries on 401", async () => {
  let calls = 0;
  installFetch(async () => {
    calls += 1;
    if (calls === 1) {
      return mockResponse(401, { success: false, msg: "token expired" });
    }
    return mockResponse(200, { success: true });
  });
  try {
    const client = new BaseDeyeClient(creds) as unknown as {
      _token: string | null;
      refreshToken: () => Promise<void>;
      request: (
        m: string,
        e: string,
        p: Record<string, unknown>,
      ) => Promise<Record<string, unknown> | null>;
    };
    client._token = "old_token";
    client.refreshToken = async () => {
      client._token = "new_token";
    };
    const result = await client.request("POST", "/endpoint", {});
    assert.equal(result?.success, true);
    assert.equal(calls, 2);
  } finally {
    uninstallFetch();
  }
});

test("request retries on token-related msg", async () => {
  let calls = 0;
  installFetch(async () => {
    calls += 1;
    if (calls === 1) {
      return mockResponse(200, { success: false, msg: "token expired" });
    }
    return mockResponse(200, { success: true, data: "value" });
  });
  try {
    const client = new BaseDeyeClient(creds) as unknown as {
      _token: string | null;
      refreshToken: () => Promise<void>;
      request: (
        m: string,
        e: string,
        p: Record<string, unknown>,
      ) => Promise<Record<string, unknown> | null>;
    };
    client._token = "old_token";
    client.refreshToken = async () => {
      client._token = "new_token";
    };
    const result = await client.request("POST", "/endpoint", {});
    assert.deepEqual(result, { success: true, data: "value" });
    assert.equal(calls, 2);
  } finally {
    uninstallFetch();
  }
});

test("request returns null on exception", async () => {
  installFetch(async () => {
    throw new Error("Connection error");
  });
  try {
    const client = new BaseDeyeClient(creds) as unknown as {
      _token: string | null;
      request: (
        m: string,
        e: string,
        p: Record<string, unknown>,
      ) => Promise<Record<string, unknown> | null>;
    };
    client._token = "token123";
    const result = await client.request("POST", "/endpoint", {});
    assert.equal(result, null);
  } finally {
    uninstallFetch();
  }
});

test("getStationList calls request with the right args", async () => {
  const client = new BaseDeyeClient(creds) as unknown as BaseDeyeClient;
  let captured: [string, string, Record<string, unknown>] | null = null;
  client.request = async (
    method: string,
    endpoint: string,
    payload: Record<string, unknown>,
  ) => {
    captured = [method, endpoint, payload];
    return null;
  };
  await client.getStationList(2, 10);
  assert.deepEqual(captured, ["POST", "/station/list", { page: 2, size: 10 }]);
});

test("timeoutMs supplies an abort signal to fetch", async () => {
  let captured: RequestInit | undefined;
  installFetch(async (_input: RequestInfo | URL, init?: RequestInit) => {
    captured = init;
    return mockResponse(200, { accessToken: "token123" });
  });
  try {
    const client = new BaseDeyeClient(creds, { timeoutMs: 5_000 });
    await client.init();
    assert.ok(captured?.signal instanceof AbortSignal);
  } finally {
    uninstallFetch();
  }
});

test("no timeout option leaves fetch without an abort signal", async () => {
  let captured: RequestInit | undefined;
  installFetch(async (_input: RequestInfo | URL, init?: RequestInit) => {
    captured = init;
    return mockResponse(200, { accessToken: "token123" });
  });
  try {
    const client = new BaseDeyeClient(creds);
    await client.init();
    assert.equal(captured?.signal, undefined);
  } finally {
    uninstallFetch();
  }
});

test("getStationData calls request with the right args", async () => {
  const client = new BaseDeyeClient(creds) as unknown as BaseDeyeClient;
  let captured: [string, string, Record<string, unknown>] | null = null;
  client.request = async (
    method: string,
    endpoint: string,
    payload: Record<string, unknown>,
  ) => {
    captured = [method, endpoint, payload];
    return null;
  };
  await client.getStationData(42);
  assert.deepEqual(captured, ["POST", "/station/latest", { stationId: 42 }]);
});
