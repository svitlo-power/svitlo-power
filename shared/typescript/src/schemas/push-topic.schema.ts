import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/** Push notification topic (`push_topics` collection). */
@Schema({ collection: "push_topics", versionKey: false, strict: false })
export class PushTopicSchemaClass {
  key!: string;
  name!: Record<string, string>;
  description!: Record<string, string>;
  enabled!: boolean;
  order!: number;
}

export const PushTopicSchema =
  SchemaFactory.createForClass(PushTopicSchemaClass);

// Index ownership stays with the Python back-end until Phase 9, so the unique
// `key` index is documented here but not declared on the schema.
export type PushTopicDocument = HydratedDocument<PushTopicSchemaClass>;
