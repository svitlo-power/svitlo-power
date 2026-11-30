import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Outbound message definition (`messages` collection).
 *
 * `bot` and `stations` hold Beanie `Link` values; see `allowed-chat.schema.ts`.
 * `migrated` is the Phase 6.1 delivery gate: the Processor delivers only
 * `migrated: true`, the legacy `periodic_send` only `migrated: false`.
 */
@Schema({ collection: "messages", versionKey: false, strict: false })
export class MessageSchemaClass {
  channel_id?: string | null;
  name?: string | null;
  message_template?: string | null;
  should_send_template?: string | null;
  timeout_template?: string | null;
  template_macros?: string | null;

  bot?: unknown | null;
  last_sent_time?: Date | null;
  enabled?: boolean | null;
  language?: string | null;

  stations!: unknown[];

  /** Delivery ownership gate added by Phase 6.1; absent means legacy. */
  migrated?: boolean | null;
}

export const MessageSchema = SchemaFactory.createForClass(MessageSchemaClass);

export type MessageDocument = HydratedDocument<MessageSchemaClass>;
