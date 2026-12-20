import { Module } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { Logger } from "nestjs-pino";
import { appConfig } from "../../config/app.config.js";
import { PROCESSING_TOKEN } from "../../tokens.js";
import { ProcessingTokenService } from "./processing-token.service.js";

@Module({
  providers: [
    {
      provide: PROCESSING_TOKEN,
      inject: [appConfig.KEY, Logger],
      useFactory: (
        config: ConfigType<typeof appConfig>,
        logger: Logger,
      ): ProcessingTokenService =>
        new ProcessingTokenService(config, fetch, Date.now, (error) =>
          logger.error({ err: error }, "Processing token acquisition failed"),
        ),
    },
  ],
  exports: [PROCESSING_TOKEN],
})
export class ProcessingTokenModule {}
