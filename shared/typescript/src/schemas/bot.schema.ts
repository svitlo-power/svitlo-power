import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/** Telegram bot document (`bots` collection). */
@Schema({ collection: "bots", versionKey: false, strict: false })
export class BotSchemaClass {
  token?: string | null;
  enabled!: boolean;
  hook_enabled!: boolean;
}

export const BotSchema = SchemaFactory.createForClass(BotSchemaClass);

export type BotDocument = HydratedDocument<BotSchemaClass>;
