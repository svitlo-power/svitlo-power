import "reflect-metadata";
import { ConfigType } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "nestjs-pino";
import { AppModule } from "./app.module.js";
import { gridReporterConfig } from "./config/grid-reporter.config.js";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  app.enableShutdownHooks();
  app.useLogger(app.get(Logger));
  const config = app.get<ConfigType<typeof gridReporterConfig>>(
    gridReporterConfig.KEY,
  );
  const logger = app.get(Logger);
  await app.listen(config.healthPort, "0.0.0.0");
  logger.log(
    `svitlo-power-grid-reporter version ${config.version} listening on port ${config.healthPort}`,
  );
}

void bootstrap();
