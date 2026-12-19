import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityClient, IdentityClientError } from "../src/identity/client.js";

test("IdentityClient sends the private token and decodes JSON", async () => {
  let requestUrl = "";
  let requestAuthorization = "";
  const client = new IdentityClient({
    baseUrl: "http://identity.local/",
    internalApiToken: "private-token",
    fetchImpl: async (input, init) => {
      requestUrl = String(input);
      requestAuthorization = new Headers(init?.headers).get("authorization")!;
      return Response.json([{ id: "user-1" }]);
    },
  });

  assert.deepEqual(await client.get("/internal/v1/users"), [{ id: "user-1" }]);
  assert.equal(requestUrl, "http://identity.local/internal/v1/users");
  assert.equal(requestAuthorization, "Bearer private-token");
});

test("IdentityClient includes request bodies and preserves upstream errors", async () => {
  let requestBody = "";
  const client = new IdentityClient({
    baseUrl: "http://identity.local",
    internalApiToken: "private-token",
    fetchImpl: async (_input, init) => {
      requestBody = String(init?.body);
      return Response.json(
        { statusCode: 404, message: "User not found" },
        { status: 404 },
      );
    },
  });

  await assert.rejects(
    client.post("/internal/v1/login-history", { userId: "user-1" }),
    (error: unknown) =>
      error instanceof IdentityClientError &&
      error.kind === "http" &&
      error.status === 404 &&
      error.detail === "User not found",
  );
  assert.deepEqual(JSON.parse(requestBody), { userId: "user-1" });
});

test("IdentityClient fails closed when service credentials are missing", async () => {
  const client = new IdentityClient({
    baseUrl: "",
    internalApiToken: "private-token",
  });

  await assert.rejects(
    client.get("/internal/v1/users"),
    (error: unknown) =>
      error instanceof IdentityClientError && error.kind === "not-configured",
  );
});
