import { Module } from "@nestjs/common";
import { ConfigModule, ConfigType } from "@nestjs/config";
import { LoggerModule } from "nestjs-pino";
import { randomUUID } from "node:crypto";
import {
  gridReporterConfig,
  validateEnvironment,
} from "./config/grid-reporter.config.js";
import { ClientsModule } from "./clients/clients.module.js";
import { HealthModule } from "./health/health.module.js";
import { MetricsModule } from "./metrics/metrics.module.js";
import { ClientPollingService } from "./polling/client-polling.service.js";
import { PollingScheduler } from "./polling/polling.scheduler.js";
import { ExtDataClient } from "./reporting/ext-data.client.js";
import { StateModule } from "./state/state.module.js";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: process.env.NODE_ENV === "production",
      envFilePath: process.env.ENV_FILE ?? "../.env",
      validate: validateEnvironment,
      load: [gridReporterConfig],
    }),
    LoggerModule.forRootAsync({
      inject: [gridReporterConfig.KEY],
      useFactory: (config: ConfigType<typeof gridReporterConfig>) => ({
        pinoHttp: {
          level: config.logLevel,
          genReqId: (request, response) => {
            const supplied = request.headers["x-request-id"];
            const requestId =
              typeof supplied === "string" &&
              /^[a-zA-Z0-9._:-]{1,128}$/.test(supplied)
                ? supplied
                : randomUUID();
            response.setHeader("X-Request-Id", requestId);
            return requestId;
          },
          redact: {
            paths: [
              "req.headers.authorization",
              "req.headers.x-request-id",
              "req.body.token",
            ],
            remove: true,
          },
          // customProps only tags request logs, so a mixin stamps every
          // application log line too (Alloy maps `service` to the Loki label).
          mixin: () => ({ service: "grid-reporter" }),
          customProps: () => ({ service: "grid-reporter" }),
          transport: config.prettyLogs
            ? {
                target: "pino-pretty",
                options: { colorize: true, singleLine: true },
              }
            : undefined,
        },
      }),
    }),
    ClientsModule,
    StateModule,
    MetricsModule,
    HealthModule,
  ],
  providers: [ExtDataClient, ClientPollingService, PollingScheduler],
})
export class AppModule {}
