import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Schema as MongooseSchema } from "mongoose";

export type OidcPayloadDocument = HydratedDocument<OidcPayloadSchemaClass>;

/**
 * Generic persistence collection for `oidc-provider` artifacts:
 * Client, Session, AccessToken, AuthorizationCode, RefreshToken, Grant,
 * Interaction, DeviceCode, BackchannelAuthenticationRequest, ReplayDetection,
 * PushedAuthorizationRequest, InitialAccessToken, RegistrationAccessToken.
 */
@Schema({
  collection: "oidc_payloads",
  versionKey: false,
})
export class OidcPayloadSchemaClass {
  @Prop({ type: String, required: true })
  model!: string;

  @Prop({ type: String, required: true })
  id!: string;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  payload!: Record<string, unknown>;

  @Prop({ type: String, default: null })
  grantId?: string | null;

  @Prop({ type: String, default: null })
  userCode?: string | null;

  @Prop({ type: String, default: null })
  uid?: string | null;

  @Prop({ type: Date, default: null })
  expiresAt?: Date | null;
}

export const OidcPayloadSchema = SchemaFactory.createForClass(
  OidcPayloadSchemaClass,
);
OidcPayloadSchema.index(
  { model: 1, id: 1 },
  { unique: true, name: "uniq_model_id" },
);
OidcPayloadSchema.index({ grantId: 1 }, { sparse: true, name: "idx_grant_id" });
OidcPayloadSchema.index(
  { userCode: 1 },
  { sparse: true, name: "idx_user_code" },
);
OidcPayloadSchema.index({ uid: 1 }, { sparse: true, name: "idx_uid" });
OidcPayloadSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: "ttl_expires_at" },
);
