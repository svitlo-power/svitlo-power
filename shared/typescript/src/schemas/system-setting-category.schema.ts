import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Settings category (`system_setting_categories` collection).
 *
 * Mirrors `SystemSettingCategory` from
 * `shared/python/shared/models/system_setting.py`. Settings reference a
 * category by `category_id`; the admin settings list groups by it.
 */
@Schema({
  collection: "system_setting_categories",
  versionKey: false,
  strict: false,
})
export class SystemSettingCategorySchemaClass {
  key!: string;
  label!: Record<string, string>;
}

export const SystemSettingCategorySchema = SchemaFactory.createForClass(
  SystemSettingCategorySchemaClass,
);

SystemSettingCategorySchema.index({ key: 1 });

export type SystemSettingCategoryDocument =
  HydratedDocument<SystemSettingCategorySchemaClass>;
