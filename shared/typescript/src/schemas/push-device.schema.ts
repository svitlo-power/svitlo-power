import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";
import type { ObjectIdRefList } from "./relations.js";

/** Push notification target (`push_devices` collection). */
@Schema({ collection: "push_devices", versionKey: false, strict: false })
export class PushDeviceSchemaClass {
  token!: string;
  platform!: "android" | "ios" | "web";
  language!: string;
  enabled!: boolean;
  /** Opt-out list: the device gets every enabled topic except these. */
  disabled_topics!: string[];
  /**
   * Empty means every building. A list of `PydanticObjectId` to
   * `buildings._id`, never resolved.
   */
  buildings!: ObjectIdRefList;
  app_version?: string | null;
  created_at!: Date;
  last_seen!: Date;
}

export const PushDeviceSchema = SchemaFactory.createForClass(
  PushDeviceSchemaClass,
);

// Index ownership stays with the Python back-end until Phase 9, so the unique
// `token` index is documented here but not declared on the schema.
export type PushDeviceDocument = HydratedDocument<PushDeviceSchemaClass>;
