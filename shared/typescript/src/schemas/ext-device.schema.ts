import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";
import type { BeanieLink } from "./relations.js";
import type { UserSchemaClass } from "./user.schema.js";

/**
 * Reporting device flashed with the ESP32 grid reporter firmware
 * (`ext_device` collection, note the singular collection name).
 *
 * `user` is a Beanie `Link[User]`; see `relations.ts`.
 */
@Schema({ collection: "ext_device", versionKey: false, strict: false })
export class ExtDeviceSchemaClass {
  mac_address!: string;
  fw_version!: string;
  fs_version!: string;
  uptime!: number;
  updated_at!: Date;
  user?: BeanieLink<UserSchemaClass, "users"> | null;
}

export const ExtDeviceSchema =
  SchemaFactory.createForClass(ExtDeviceSchemaClass);

ExtDeviceSchema.index({ mac_address: 1 });

export type ExtDeviceDocument = HydratedDocument<ExtDeviceSchemaClass>;
