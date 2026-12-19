import { Module } from "@nestjs/common";
import { ConfigModule, ConfigType } from "@nestjs/config";
import { LoggerModule } from "nestjs-pino";
import { randomUUID } from "node:crypto";
import {
  identityConfig,
  validateEnvironment,
} from "./config/identity.config.js";
import { DatabaseModule } from "./database/database.module.js";
import { HealthModule } from "./health/health.module.js";
import { InternalUsersModule } from "./internal/internal-users.module.js";
import { MetricsModule } from "./metrics/metrics.module.js";
import { OidcModule } from "./oidc/oidc.module.js";

/**
 * Root application module for the Svitlo Power Identity Service.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: process.env.NODE_ENV === "production",
      envFilePath: process.env.ENV_FILE ?? "../.env",
      validate: validateEnvironment,
      load: [identityConfig],
    }),
    LoggerModule.forRootAsync({
      inject: [identityConfig.KEY],
      useFactory: (config: ConfigType<typeof identityConfig>) => ({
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
              "req.headers.cookie",
              "req.headers.x-request-id",
              "req.body.password",
              "req.body.client_secret",
              "req.body.subject_token",
              "req.body.refresh_token",
              "res.headers['set-cookie']",
            ],
            remove: true,
          },
          customProps: () => ({ service: "identity" }),
          transport: config.prettyLogs
            ? {
                target: "pino-pretty",
                options: { colorize: true, singleLine: true },
              }
            : undefined,
        },
      }),
    }),
    MetricsModule,
    DatabaseModule,
    HealthModule,
    InternalUsersModule,
    OidcModule,
  ],
})
export class AppModule {}
