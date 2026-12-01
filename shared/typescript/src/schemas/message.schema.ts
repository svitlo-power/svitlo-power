import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";
import type { BeanieLink, BeanieLinkList } from "./relations.js";
import type { BotSchemaClass } from "./bot.schema.js";
import type { StationSchemaClass } from "./station.schema.js";

/**
 * Outbound message definition (`messages` collection).
 *
 * `bot` is a Beanie `Link[Bot]` and `stations` a list of `Link[Station]`; see
 * `relations.ts`.
 *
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

  bot?: BeanieLink<BotSchemaClass, "bots"> | null;
  last_sent_time?: Date | null;
  enabled?: boolean | null;
  language?: string | null;

  stations!: BeanieLinkList<StationSchemaClass, "stations">;

  /** Delivery ownership gate added by Phase 6.1; absent means legacy. */
  migrated?: boolean | null;
}

export const MessageSchema = SchemaFactory.createForClass(MessageSchemaClass);

export type MessageDocument = HydratedDocument<MessageSchemaClass>;
