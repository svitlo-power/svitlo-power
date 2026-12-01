import { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";

/**
 * Builds the published `/internal/v1` OpenAPI document.
 *
 * The document is **generated from the DTOs and controllers**, not
 * hand-maintained, so a contract change cannot be made without the drift test
 * noticing. `processing/contracts/processing-api.v1.openapi.json` is the
 * committed snapshot; regenerate it with:
 *
 * ```bash
 * npm run contract:update -w svitlo-power-processing
 * ```
 *
 * Only `/internal/v1/**` is exported. The health and metrics surfaces are
 * container probes, not part of the service-to-service contract.
 */
export function internalApiDocument(
  app: INestApplication,
): Record<string, unknown> {
  const config = new DocumentBuilder()
    .setTitle("Svitlo Power Processing API")
    .setDescription(
      [
        "Internal service-to-service API served by the NestJS `processing` service.",
        "",
        "Every route requires `Authorization: Bearer $INTERNAL_API_TOKEN`. The",
        "Processor answers **401** when the token is missing, wrong, or unset —",
        "it fails closed. This differs from the Python back-end, whose own",
        "`require_internal_token` answers **503** for an unconfigured token, so a",
        "proxy client must not conflate the two.",
        "",
        "Versioned: breaking changes require a new version (`v2`).",
      ].join("\n"),
    )
    .setVersion("1.0.0")
    .addServer("/", "Processing service")
    .addBearerAuth(
      { type: "http", scheme: "bearer", bearerFormat: "INTERNAL_API_TOKEN" },
      "internal-token",
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);
  return normaliseUndefined({
    openapi: document.openapi,
    info: document.info,
    servers: document.servers,
    tags: document.tags,
    paths: filterPaths(document.paths ?? {}),
    components: document.components,
  });
}

/**
 * Drops `undefined` properties before the document is serialised.
 *
 * `SwaggerModule` leaves e.g. `servers[0].variables` as an explicit
 * `undefined`. `JSON.stringify` omits those keys, so the committed file has no
 * `variables` member while the in-memory document does, and a naive
 * `deepEqual` would report drift on every run.
 */
function normaliseUndefined(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/**
 * Keeps only the `/internal/v1` paths.
 *
 * The health routes stay public and are deliberately excluded: they are
 * container probes, and publishing them as contract surface would suggest they
 * are callable by other services.
 */
function filterPaths(paths: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(paths).filter(([path]) => path.startsWith("/internal/v1")),
  );
}
