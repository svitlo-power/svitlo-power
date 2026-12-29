import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Types } from "mongoose";

export type IdentityUserDocument = HydratedDocument<IdentityUserSchemaClass>;

/**
 * Identity-owned `users` collection in `svitlo_power_identity`.
 *
 * Preserves every field from the legacy `svitlo_power.users` schema so Phase 7b
 * migration scripts can import documents without loss, and adds OIDC identity
 * metadata (`sub`, `createdAt`, `updatedAt`, `lastLoginAt`).
 */
@Schema({
  collection: "users",
  versionKey: false,
  timestamps: { createdAt: "createdAt", updatedAt: "updatedAt" },
})
export class IdentityUserSchemaClass {
  _id!: Types.ObjectId;

  /** Stable, immutable OIDC subject identifier (UUID). */
  @Prop({ type: String, required: true, unique: true })
  sub!: string;

  /** Legacy username/email identifier (unique). */
  @Prop({ type: String, required: true, unique: true })
  name!: string;

  /** Password hash (bcrypt from legacy, rehashed on login when upgrading). */
  @Prop({ type: String, default: null })
  password?: string | null;

  @Prop({ type: Boolean, default: true })
  is_active!: boolean;

  @Prop({ type: Boolean, default: false })
  is_reporter!: boolean;

  @Prop({ type: Boolean, default: false })
  is_admin!: boolean;

  /**
   * Explicit Identity roles (Phase 7.9): `admin` and/or `reporter`.
   *
   * Existing documents without `roles` are mapped from `is_admin` /
   * `is_reporter` on read and by the roles migration script.
   */
  @Prop({
    type: [String],
    enum: ["admin", "reporter"],
    default: [],
  })
  roles!: ("admin" | "reporter")[];

  @Prop({ type: String, default: null })
  api_key?: string | null;

  @Prop({ type: String, default: null })
  password_reset_token?: string | null;

  @Prop({ type: Date, default: null })
  reset_token_expiration?: Date | null;

  @Prop({ type: String, enum: ["ping", "event", null], default: null })
  report_mode?: "ping" | "event" | null;

  @Prop({ type: Date, default: null })
  lastLoginAt?: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const IdentityUserSchema = SchemaFactory.createForClass(
  IdentityUserSchemaClass,
);
IdentityUserSchema.index(
  { password_reset_token: 1 },
  { sparse: true, name: "idx_password_reset_token" },
);
IdentityUserSchema.index(
  { api_key: 1 },
  {
    unique: true,
    name: "uniq_api_key",
    partialFilterExpression: { api_key: { $type: "string" } },
  },
);
