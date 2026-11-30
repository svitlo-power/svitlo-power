import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Pending chat request awaiting admin approval (`chat_requests` collection).
 *
 * `bot` holds a Beanie `Link`; see `allowed-chat.schema.ts`.
 */
@Schema({ collection: "chat_requests", versionKey: false, strict: false })
export class ChatRequestSchemaClass {
  chat_id?: string | null;
  bot: unknown;
  request_date!: Date;
}

export const ChatRequestSchema = SchemaFactory.createForClass(
  ChatRequestSchemaClass,
);

export type ChatRequestDocument = HydratedDocument<ChatRequestSchemaClass>;
