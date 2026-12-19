import { Module } from "@nestjs/common";
import { InteractionController } from "./interaction.controller.js";
import { MongooseOidcPayloadStore } from "./mongoose-oidc-payload.store.js";
import { OIDC_PAYLOAD_STORE, OidcService } from "./oidc.service.js";

@Module({
  controllers: [InteractionController],
  providers: [
    MongooseOidcPayloadStore,
    {
      provide: OIDC_PAYLOAD_STORE,
      useExisting: MongooseOidcPayloadStore,
    },
    OidcService,
  ],
  exports: [OidcService, OIDC_PAYLOAD_STORE],
})
export class OidcModule {}
