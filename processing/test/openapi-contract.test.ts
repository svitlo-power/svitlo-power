import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { internalApiDocument } from "../src/http/internal-api.document.js";
import { InternalContractModule } from "../src/http/internal-contract.module.js";

/**
 * Contract drift test.
 *
 * Follows the `back-end/contracts/internal-app-api.v1.openapi.json` precedent:
 * the committed document is compared against what the application actually
 * serves, and the test fails when they differ. Regenerate with
 * `npm run contract:update -w svitlo-power-processing`.
 *
 * The DTO half of the acceptance criteria is covered by construction: the
 * document is generated from the DTOs, so a DTO change *is* a contract change
 * and fails here. `query-dto.test.ts` covers the parts of the legacy semantics
 * that a schema cannot express.
 */
// Resolved from the package root, not `import.meta.dirname`: the test runs
// from `dist/test`, so a relative path would point inside `dist`.
const CONTRACT_PATH = process.env.PROCESSING_CONTRACT_PATH
  ? resolve(process.env.PROCESSING_CONTRACT_PATH)
  : resolve(process.cwd(), "contracts/processing-api.v1.openapi.json");

async function buildDocument(): Promise<Record<string, unknown>> {
  const app = await NestFactory.create<NestExpressApplication>(
    InternalContractModule,
    { logger: false, bodyParser: false },
  );
  app.useBodyParser("json");
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
  );
  const document = internalApiDocument(app);
  await app.close();
  return document;
}

test("the published OpenAPI document matches the served routes", async () => {
  const actual = await buildDocument();
  const committed = JSON.parse(readFileSync(CONTRACT_PATH, "utf8")) as Record<
    string,
    unknown
  >;

  assert.deepEqual(
    actual,
    committed,
    "Processing API contract changed. If intentional, regenerate with " +
      "npm run contract:update -w svitlo-power-processing and coordinate " +
      "the change with the back-end proxy client.",
  );
});

test("the contract covers only the internal surface", async () => {
  const document = await buildDocument();
  const paths = document.paths as Record<string, unknown>;

  assert.ok(Object.keys(paths).length > 0, "no paths published");
  for (const path of Object.keys(paths)) {
    assert.ok(
      path.startsWith("/internal/v1"),
      `unexpected path outside /internal/v1: ${path}`,
    );
  }
  // Health and metrics are container probes, not service-to-service contract.
  assert.equal(paths["/health/live"], undefined);
  assert.equal(paths["/health/ready"], undefined);
});

test("every operation requires the internal token and documents 401", async () => {
  const document = await buildDocument();
  const paths = document.paths as Record<
    string,
    Record<string, Record<string, unknown>>
  >;

  for (const [path, operations] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(operations)) {
      assert.deepEqual(
        operation.security,
        [{ "internal-token": [] }],
        `${method.toUpperCase()} ${path} must require the internal token`,
      );
      const responses = operation.responses as Record<string, unknown>;
      assert.ok(
        responses["401"],
        `${method.toUpperCase()} ${path} must document 401`,
      );
    }
  }
});

test("the contract declares the bearer scheme the guard enforces", async () => {
  const document = await buildDocument();
  const components = document.components as Record<string, unknown>;
  const securitySchemes = components.securitySchemes as Record<
    string,
    Record<string, unknown>
  >;

  assert.deepEqual(securitySchemes["internal-token"], {
    type: "http",
    scheme: "bearer",
    bearerFormat: "INTERNAL_API_TOKEN",
  });
});

/**
 * The preview route is a 1:1 port of the legacy `getPreview` contract, so its
 * shape is asserted field by field rather than left to the drift test: a rename
 * would be a legitimate-looking contract change that breaks the admin UI.
 */
test("the preview contract matches the legacy getPreview shape", async () => {
  const document = await buildDocument();
  const paths = document.paths as Record<string, Record<string, unknown>>;
  const operation = paths["/internal/v1/messages/preview"].post as Record<
    string,
    unknown
  >;
  const components = document.components as Record<
    string,
    Record<string, unknown>
  >;
  const schemas = components.schemas as Record<string, Record<string, unknown>>;

  const request = schemas.MessagePreviewRequestDto;
  assert.ok(request, "MessagePreviewRequestDto must be published");
  assert.deepEqual(Object.keys(request.properties as object).sort(), [
    "id",
    "language",
    "messageTemplate",
    "migrated",
    "name",
    "shouldSendTemplate",
    "stations",
    "templateMacros",
    "timeoutTemplate",
  ]);
  // Only `id` is optional: it merely supplies `last_sent_time`.
  assert.deepEqual(request.required, [
    "name",
    "messageTemplate",
    "timeoutTemplate",
    "stations",
    "language",
  ]);

  const response = schemas.MessagePreviewResponseDto;
  assert.ok(response, "MessagePreviewResponseDto must be published");
  assert.deepEqual(Object.keys(response.properties as object).sort(), [
    "data",
    "message",
    "nextSendTime",
    "shouldSend",
    "success",
    "timeout",
  ]);

  // A render failure is an error response, never `success: false`.
  const responses = operation.responses as Record<string, unknown>;
  assert.ok(responses["500"], "a render failure must be a 500");
});

/**
 * The delivery route is new in 6.6, so its shape is pinned here too: the
 * back-end proxy client is generated against it, and a rename would be a
 * legitimate-looking contract change that breaks the cutover.
 */
test("the deliver contract carries the dedup fields", async () => {
  const document = await buildDocument();
  const paths = document.paths as Record<string, Record<string, unknown>>;
  const operation = paths["/internal/v1/messages/deliver"].post as Record<
    string,
    unknown
  >;
  const components = document.components as Record<
    string,
    Record<string, unknown>
  >;
  const schemas = components.schemas as Record<string, Record<string, unknown>>;

  const request = schemas.MessageDeliverRequestDto;
  assert.ok(request, "MessageDeliverRequestDto must be published");
  assert.deepEqual(Object.keys(request.properties as object).sort(), [
    "botId",
    "channelId",
    "content",
    "deliveryId",
    "messageId",
    "scheduledAt",
  ]);
  // `messageId` is optional: it only supplies the `last_sent_time` stamp.
  assert.deepEqual(request.required, [
    "deliveryId",
    "botId",
    "channelId",
    "content",
    "scheduledAt",
  ]);

  const response = schemas.MessageDeliverResponseDto;
  assert.ok(response, "MessageDeliverResponseDto must be published");
  assert.deepEqual(Object.keys(response.properties as object).sort(), [
    "deliveryId",
    "lastSentTime",
    "status",
    "success",
  ]);

  // A duplicate is a 200, and an upstream Telegram failure is a 502.
  const responses = operation.responses as Record<string, unknown>;
  assert.ok(responses["200"], "a duplicate must be answered with 200");
  assert.ok(responses["502"], "a Telegram failure must be a 502");
});
