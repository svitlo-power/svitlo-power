import "reflect-metadata";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { InternalContractModule } from "./http/internal-contract.module.js";
import { internalApiDocument } from "./http/internal-api.document.js";

/**
 * Regenerates `processing/contracts/processing-api.v1.openapi.json`.
 *
 * Run with `npm run contract:update -w svitlo-power-processing`. The drift test
 * in `test/openapi-contract.test.ts` fails when the committed file no longer
 * matches what this script produces, which is what makes the DTOs the single
 * source of truth for the wire contract.
 *
 * The application is created but never `listen()`ed: generating the document
 * must not open a port or need MongoDB. `InternalContractModule` is used rather
 * than `AppModule` for the same reason — `AppModule` opens Redis and Mongo
 * connections while it initialises.
 */
async function main(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(
    InternalContractModule,
    { logger: false, bodyParser: false },
  );
  app.useBodyParser("json");
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
  );

  const document = internalApiDocument(app);
  const target = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../contracts/processing-api.v1.openapi.json",
  );
  writeFileSync(target, JSON.stringify(document, null, 2) + "\n", "utf8");
  process.stdout.write(`Wrote ${target}\n`);

  await app.close();
}

await main();
