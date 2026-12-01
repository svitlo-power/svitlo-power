import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";
import type { ObjectIdRef } from "./relations.js";

/** Reporter observation document (`ext_data` collection, time series). */
@Schema({ collection: "ext_data", versionKey: false, strict: false })
export class ExtDataSchemaClass {
  /** `PydanticObjectId` to `users._id`; never resolved. */
  user_id!: ObjectIdRef;
  grid_state!: boolean;
  received_at!: Date;
}

export const ExtDataSchema = SchemaFactory.createForClass(ExtDataSchemaClass);

ExtDataSchema.index({ user_id: 1, received_at: -1 });

export type ExtDataDocument = HydratedDocument<ExtDataSchemaClass>;
