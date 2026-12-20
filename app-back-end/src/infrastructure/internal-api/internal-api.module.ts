import { Module } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { InternalApiClient } from "../../shared.js";
import { appConfig } from "../../config/app.config.js";
import { INTERNAL_API, PROCESSING_TOKEN } from "../../tokens.js";
import { ProcessingTokenModule } from "./processing-token.module.js";
import { ProcessingTokenService } from "./processing-token.service.js";

@Module({
  imports: [ProcessingTokenModule],
  providers: [
    {
      provide: INTERNAL_API,
      inject: [appConfig.KEY, PROCESSING_TOKEN],
      useFactory: (
        config: ConfigType<typeof appConfig>,
        tokenService: ProcessingTokenService,
      ) =>
        new InternalApiClient(
          config.internalApiUrl,
          () => tokenService.getAccessToken(),
          config.internalApiTimeoutMs,
        ),
    },
  ],
  exports: [INTERNAL_API],
})
export class InternalApiModule {}
