import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";
import type { BeanieLink, BeanieLinkList } from "./relations.js";
import type { StationSchemaClass } from "./station.schema.js";
import type { UserSchemaClass } from "./user.schema.js";

/**
 * Building document (`buildings` collection).
 *
 * `station` is a Beanie `Link[Station]` and `report_users` a list of
 * `Link[User]`. Both serialise to either a bare ObjectId or a
 * `{ "$ref": ..., "$id": ... }` DBRef-like object; `resolveLinkId` normalises
 * both shapes.
 */
@Schema({ collection: "buildings", versionKey: false, strict: false })
export class BuildingSchemaClass {
  name!: Record<string, string>;
  color!: string;
  enabled!: boolean;
  station!: BeanieLink<StationSchemaClass, "stations"> | null;
  report_users!: BeanieLinkList<UserSchemaClass, "users">;
  order!: number;
}

export const BuildingSchema = SchemaFactory.createForClass(BuildingSchemaClass);

BuildingSchema.index({ order: 1 });
BuildingSchema.index({ enabled: 1, order: 1 });

export type BuildingDocument = HydratedDocument<BuildingSchemaClass>;
