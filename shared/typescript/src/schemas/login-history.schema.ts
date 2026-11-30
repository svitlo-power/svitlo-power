import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/** Admin login audit entry (`login_history` collection). */
@Schema({ collection: "login_history", versionKey: false, strict: false })
export class LoginHistorySchemaClass {
  user_id!: unknown;
  login_time!: Date;
  ip_address?: string | null;
}

export const LoginHistorySchema = SchemaFactory.createForClass(
  LoginHistorySchemaClass,
);

LoginHistorySchema.index({ user_id: 1, login_time: -1 });

export type LoginHistoryDocument = HydratedDocument<LoginHistorySchemaClass>;
