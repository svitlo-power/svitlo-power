import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { HttpException } from "@nestjs/common";
import { IdentityService } from "../src/identity/identity.service.js";
import { InternalReadController } from "../src/http/internal-read.controller.js";

test("Identity client failures map to domain 400/404 and service 502/503", async () => {
  const server = createServer((request, response) => {
    const status = Number(request.url?.split("/").pop());
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({ statusCode: status, message: "identity error" }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  const identity = new IdentityService({
    identityApiUrl: `http://127.0.0.1:${address.port}`,
    internalApiToken: "test-internal-token",
  } as never);

  try {
    for (const [status, expected] of [
      [400, 400],
      [404, 404],
      [409, 409],
      [503, 503],
      [401, 502],
      [500, 502],
    ]) {
      await assert.rejects(identity.get(`/internal/v1/${status}`), (error) => {
        assert.ok(error instanceof HttpException);
        assert.equal(error.getStatus(), expected);
        return true;
      });
    }

    const unconfigured = new IdentityService({
      identityApiUrl: "",
      internalApiToken: "",
    } as never);
    await assert.rejects(unconfigured.get("/internal/v1/users"), (error) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), 503);
      return true;
    });
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("internal login-history reads use Identity when the flag is enabled", async () => {
  const calls: string[] = [];
  const controller = new InternalReadController(
    { loginHistoryViaIdentity: true } as never,
    {
      getLoginHistory: async () => {
        assert.fail("legacy login history must not be queried");
      },
    } as never,
    {} as never,
    {
      get: async (path: string) => {
        calls.push(path);
        return [
          {
            id: "history-1",
            userId: "user-1",
            loginTime: "2026-12-19T10:20:30.000Z",
            ipAddress: "192.0.2.1",
          },
        ];
      },
    } as never,
  );

  const history = await controller.getLoginHistory("user-1");

  assert.deepEqual(calls, ["/internal/v1/users/user-1/login-history"]);
  assert.deepEqual(history, [
    {
      id: "history-1",
      userId: "user-1",
      loginTime: "2026-12-19T10:20:30",
      ipAddress: "192.0.2.1",
    },
  ]);
});
