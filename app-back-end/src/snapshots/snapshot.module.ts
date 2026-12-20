import { Module } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { RedisClientType } from "redis";
import { Logger } from "nestjs-pino";
import { appConfig } from "../config/app.config.js";
import { RedisModule } from "../infrastructure/redis/redis.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { DashboardSnapshotClient } from "../shared.js";
import {
  PROCESSING_TOKEN,
  REDIS_READER,
  REDIS_SUBSCRIBER,
  SNAPSHOT_CLIENT,
} from "../tokens.js";
import { ProcessingTokenModule } from "../infrastructure/internal-api/processing-token.module.js";
import { ProcessingTokenService } from "../infrastructure/internal-api/processing-token.service.js";
import { SnapshotService } from "./snapshot.service.js";

@Module({
  imports: [RedisModule, MetricsModule, ProcessingTokenModule],
  providers: [
    {
      provide: SNAPSHOT_CLIENT,
      inject: [
        REDIS_READER,
        REDIS_SUBSCRIBER,
        appConfig.KEY,
        MetricsService,
        PROCESSING_TOKEN,
        Logger,
      ],
      useFactory: (
        reader: RedisClientType,
        subscriber: RedisClientType,
        config: ConfigType<typeof appConfig>,
        metrics: MetricsService,
        tokenService: ProcessingTokenService,
        logger: Logger,
      ) =>
        new DashboardSnapshotClient({
          reader,
          subscriber,
          refreshUrl: config.snapshotRefreshUrl,
          refreshTokenProvider: () => tokenService.getAccessToken(),
          onRefreshError: (error) =>
            logger.error(
              { err: error },
              "Dashboard snapshot refresh request failed",
            ),
          staleThresholdSeconds: config.snapshotStaleThresholdSeconds,
          reconciliationIntervalMs: config.snapshotReconciliationIntervalMs,
          requestedBy: "app-back-end",
          metrics,
        }),
    },
    SnapshotService,
  ],
  exports: [SnapshotService],
})
export class SnapshotModule {}
