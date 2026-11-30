import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Reporting device flashed with the ESP32 grid reporter firmware
 * (`ext_device` collection, note the singular collection name).
 *
 * `user` holds a Beanie `Link`; see `allowed-chat.schema.ts`.
 */
@Schema({ collection: "ext_device", versionKey: false, strict: false })
export class ExtDeviceSchemaClass {
  mac_address!: string;
  fw_version!: string;
  fs_version!: string;
  uptime!: number;
  updated_at!: Date;
  user?: unknown | null;
}

export const ExtDeviceSchema =
  SchemaFactory.createForClass(ExtDeviceSchemaClass);

ExtDeviceSchema.index({ mac_address: 1 });

export type ExtDeviceDocument = HydratedDocument<ExtDeviceSchemaClass>;
