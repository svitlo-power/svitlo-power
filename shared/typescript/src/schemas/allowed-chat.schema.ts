import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Chat that is allowed to talk to a bot (`allowed_chats` collection).
 *
 * `bot` holds a Beanie `Link`, which serialises to either a bare ObjectId or a
 * `{ "$ref": ..., "$id": ... }` DBRef-like object. Both shapes are normalised by
 * `resolveLinkId` in the repository layer.
 */
@Schema({ collection: "allowed_chats", versionKey: false, strict: false })
export class AllowedChatSchemaClass {
  chat_id?: string | null;
  bot: unknown;
  approve_date!: Date;
}

export const AllowedChatSchema = SchemaFactory.createForClass(
  AllowedChatSchemaClass,
);

export type AllowedChatDocument = HydratedDocument<AllowedChatSchemaClass>;
