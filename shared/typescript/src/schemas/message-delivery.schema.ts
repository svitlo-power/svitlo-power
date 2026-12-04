import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Delivery idempotency ledger (`message_deliveries` collection).
 *
 * One row per `(message, scheduled tick)` pair, claimed by
 * `POST /internal/v1/messages/deliver`. The Processor relies on the **unique
 * `delivery_id` index** to detect a duplicate — a duplicate-key error means
 * "already sent", not a failure — and that record has to survive a Redis
 * flush, which is why it lives in Mongo rather than in the lease namespace.
 *
 * Owned by the Python back-end (`shared/python/shared/models/
 * message_delivery.py`), which also owns the index until Phase 9:
 * `autoIndex` stays off, so this schema documents the shape only.
 */
@Schema({
  collection: "message_deliveries",
  versionKey: false,
  strict: false,
})
export class MessageDeliverySchemaClass {
  delivery_id!: string;
  message_id!: string;
  channel_id?: string | null;
  status?: "pending" | "sent" | "failed" | "retrying" | null;
  scheduled_at?: Date | null;
  created_at?: Date | null;
  sent_at?: Date | null;
  error?: string | null;
}

export const MessageDeliverySchema = SchemaFactory.createForClass(
  MessageDeliverySchemaClass,
);

export type MessageDeliveryDocument =
  HydratedDocument<MessageDeliverySchemaClass>;
