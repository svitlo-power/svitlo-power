import { Global, Module } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { MongooseModule } from "@nestjs/mongoose";
import { identityConfig } from "../config/identity.config.js";
import {
  LoginHistorySchema,
  LoginHistorySchemaClass,
} from "./schemas/login-history.schema.js";
import {
  OidcPayloadSchema,
  OidcPayloadSchemaClass,
} from "./schemas/oidc-payload.schema.js";
import {
  IdentityUserSchema,
  IdentityUserSchemaClass,
} from "./schemas/user.schema.js";
import { LoginHistoryRepository } from "./repositories/login-history.repository.js";
import { UsersRepository } from "./repositories/users.repository.js";

/**
 * Dedicated Mongoose connection to the isolated identity database
 * (`svitlo_power_identity`). Never shares credentials or a connection with
 * `svitlo_power`.
 */
@Global()
@Module({
  imports: [
    MongooseModule.forRootAsync({
      inject: [identityConfig.KEY],
      useFactory: (config: ConfigType<typeof identityConfig>) => ({
        uri: config.mongoUri,
        dbName: config.mongoDatabase,
        serverSelectionTimeoutMS: 5_000,
      }),
    }),
    MongooseModule.forFeature([
      { name: IdentityUserSchemaClass.name, schema: IdentityUserSchema },
      { name: LoginHistorySchemaClass.name, schema: LoginHistorySchema },
      { name: OidcPayloadSchemaClass.name, schema: OidcPayloadSchema },
    ]),
  ],
  providers: [UsersRepository, LoginHistoryRepository],
  exports: [MongooseModule, UsersRepository, LoginHistoryRepository],
})
export class DatabaseModule {}
