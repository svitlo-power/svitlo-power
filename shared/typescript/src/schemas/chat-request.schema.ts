import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";
import type { BeanieLink } from "./relations.js";
import type { BotSchemaClass } from "./bot.schema.js";

/**
 * Pending chat request awaiting admin approval (`chat_requests` collection).
 *
 * `bot` is a Beanie `Link[Bot]`; see `allowed-chat.schema.ts`.
 */
@Schema({ collection: "chat_requests", versionKey: false, strict: false })
export class ChatRequestSchemaClass {
  chat_id?: string | null;
  bot!: BeanieLink<BotSchemaClass, "bots"> | null;
  request_date!: Date;
}

export const ChatRequestSchema = SchemaFactory.createForClass(
  ChatRequestSchemaClass,
);

export type ChatRequestDocument = HydratedDocument<ChatRequestSchemaClass>;
