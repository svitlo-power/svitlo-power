import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Types } from "mongoose";

export type LoginHistoryDocument = HydratedDocument<LoginHistorySchemaClass>;

/**
 * Identity-owned `login_history` collection in `svitlo_power_identity`.
 *
 * Preserves legacy fields (`user_id`, `login_time`, `ip_address`) for Phase 7b
 * migration parity.
 *
 * The collection is a MongoDB **timeseries** collection: `login_time` is the
 * time field and `user_id` the meta field, so per-user login history is one
 * indexed range scan and MongoDB can expire old rows with TTL.
 */
@Schema({
  collection: "login_history",
  versionKey: false,
  timeseries: {
    timeField: "login_time",
    metaField: "user_id",
    granularity: "seconds",
  },
})
export class LoginHistorySchemaClass {
  _id!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, ref: "IdentityUser" })
  user_id!: Types.ObjectId;

  @Prop({ type: Date, required: true, default: () => new Date() })
  login_time!: Date;

  @Prop({ type: String, default: null })
  ip_address?: string | null;
}

export const LoginHistorySchema = SchemaFactory.createForClass(
  LoginHistorySchemaClass,
);
LoginHistorySchema.index(
  { user_id: 1, login_time: -1 },
  { name: "idx_user_login_time_desc" },
);
