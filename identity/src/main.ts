import "reflect-metadata";
import { ValidationPipe } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Logger } from "nestjs-pino";
import { AppModule } from "./app.module.js";
import { identityConfig } from "./config/identity.config.js";
import { InternalUsersModule } from "./internal/internal-users.module.js";
import { createMetricsServer } from "./metrics/metrics.server.js";
import { MetricsService } from "./metrics/metrics.service.js";
import { mountOidcMiddleware } from "./oidc/mount-oidc.js";
import { OidcService } from "./oidc/oidc.service.js";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // oidc-provider parses request bodies itself via koa-body; global Express
    // body parsing would consume the stream before POST /token sees it.
    bodyParser: false,
  });
  app.enableShutdownHooks();
  app.useLogger(app.get(Logger));
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  const config = app.get<ConfigType<typeof identityConfig>>(identityConfig.KEY);

  const openApiConfig = new DocumentBuilder()
    .setTitle("Svitlo Power Identity Internal API")
    .setDescription(
      "Versioned private user and login-history API. Every route requires " +
        "Authorization: Bearer $INTERNAL_API_TOKEN; requests fail closed " +
        "with 401 when the token is missing, wrong, or unconfigured.",
    )
    .setVersion("1.0.0")
    .addBearerAuth(
      { type: "http", scheme: "bearer", bearerFormat: "INTERNAL_API_TOKEN" },
      "internal-token",
    )
    .build();
  const openApiDocument = SwaggerModule.createDocument(app, openApiConfig, {
    include: [InternalUsersModule],
  });
  SwaggerModule.setup("internal/v1/docs", app, openApiDocument, {
    jsonDocumentUrl: "internal/v1/openapi.json",
  });

  const oidc = app.get(OidcService);
  await oidc.initialize();
  mountOidcMiddleware(app, oidc);

  const metricsServer = createMetricsServer(app.get(MetricsService));
  await app.listen(config.port, "0.0.0.0");
  metricsServer.listen(config.metricsPort, "0.0.0.0");
  const closeMetrics = () => metricsServer.close();
  process.once("SIGTERM", closeMetrics);
  process.once("SIGINT", closeMetrics);
}

void bootstrap();
