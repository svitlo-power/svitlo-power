import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";
import type { BeanieLink } from "./relations.js";
import type { BotSchemaClass } from "./bot.schema.js";

/**
 * Chat that is allowed to talk to a bot (`allowed_chats` collection).
 *
 * `bot` is a Beanie `Link[Bot]`, stored as a DBRef or — after
 * `fetch_links=True` — a bare ObjectId. `resolveLinkId` normalises both.
 */
@Schema({ collection: "allowed_chats", versionKey: false, strict: false })
export class AllowedChatSchemaClass {
  chat_id?: string | null;
  bot!: BeanieLink<BotSchemaClass, "bots"> | null;
  approve_date!: Date;
}

export const AllowedChatSchema = SchemaFactory.createForClass(
  AllowedChatSchemaClass,
);

export type AllowedChatDocument = HydratedDocument<AllowedChatSchemaClass>;
