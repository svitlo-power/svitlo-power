import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  SystemSettingCategoryDocument,
  SystemSettingCategorySchemaClass,
  SystemSettingDocument,
  SystemSettingSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";

/** `SystemSettingCategory` view. */
export interface SystemSettingCategoryRecord {
  id: string;
  key: string;
  label: Record<string, string>;
}

/**
 * Read-only access to `system_settings`.
 *
 * Mirrors `SettingsRepository.get_settings_by_keys` plus the typed getters from
 * `SettingsService`, including the fallback chain value → default_value →
 * caller default.
 */
@Injectable()
export class SettingsRepository {
  constructor(
    @InjectModel("SystemSetting")
    private readonly model: Model<SystemSettingDocument>,
    @InjectModel("SystemSettingCategory")
    private readonly categoryModel: Model<SystemSettingCategoryDocument>,
  ) {}

  /** Every setting document, unfiltered. */
  async getAllSettings(): Promise<SystemSettingSchemaClass[]> {
    return this.model.find().lean<SystemSettingSchemaClass[]>().exec();
  }

  /** One setting by key, or null when absent. */
  async getSetting(key: string): Promise<SystemSettingSchemaClass | null> {
    const document = await this.model
      .findOne({ key })
      .lean<SystemSettingSchemaClass | null>()
      .exec();
    return document ?? null;
  }

  /** Every settings category. */
  async getCategories(): Promise<SystemSettingCategoryRecord[]> {
    const documents = await this.categoryModel
      .find()
      .lean<(SystemSettingCategorySchemaClass & { _id: unknown })[]>()
      .exec();
    return documents.map((document) => ({
      id: String(document._id),
      key: document.key,
      label: document.label ?? {},
    }));
  }

  async getSettingsByKeys(
    keys: string[],
  ): Promise<Map<string, SystemSettingSchemaClass>> {
    if (keys.length === 0) return new Map();
    const documents = await this.model
      .find({ key: { $in: keys } })
      .lean<SystemSettingSchemaClass[]>()
      .exec();
    return new Map(documents.map((document) => [document.key, document]));
  }

  /** Current value of a setting, falling back to its default then `fallback`. */
  async getValue<T = unknown>(key: string, fallback: T): Promise<T> {
    const settings = await this.getSettingsByKeys([key]);
    const setting = settings.get(key);
    if (!setting) return fallback;
    if (setting.value !== null && setting.value !== undefined) {
      return setting.value as T;
    }
    if (setting.default_value !== null && setting.default_value !== undefined) {
      return setting.default_value as T;
    }
    return fallback;
  }

  async getNumber(key: string, fallback = 0): Promise<number> {
    const value = await this.getValue<unknown>(key, fallback);
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  async getInt(key: string, fallback = 0): Promise<number> {
    const value = await this.getValue<unknown>(key, fallback);
    const parsed = Number.parseInt(String(value), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  async getText(key: string, fallback = ""): Promise<string> {
    const value = await this.getValue<unknown>(key, fallback);
    return value === null || value === undefined ? fallback : String(value);
  }

  async getBoolean(key: string, fallback = false): Promise<boolean> {
    const value = await this.getValue<unknown>(key, fallback);
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
      return ["true", "1", "yes", "on"].includes(value.toLowerCase());
    }
    return Boolean(value);
  }

  /**
   * Sets a setting's value, mirroring `SettingsService.set_value`: the
   * existing document's `value` and `updated_at` are updated and the setting
   * is returned; a missing key returns null and writes nothing.
   *
   * The outage-schedule fetch uses this for the name-to-id rewrite (#226):
   * after `setValue` it persists `setting_type = "number"` through
   * {@link saveSetting}, exactly as the legacy job does.
   */
  async setValue(
    key: string,
    value: unknown,
  ): Promise<SystemSettingSchemaClass | null> {
    // Via updateOne rather than document.save(): the `value`/`updated_at`
    // paths are not tracked schema paths (declared `unknown`), so a
    // document save silently persists nothing.
    //
    // Datetime-typed values arrive as ISO strings (the back-end forwards
    // Pydantic-coerced datetimes serialized to JSON) and are stored as
    // strings; on rollback Python's `get_datetime` parses them back via
    // `fromisoformat`, so the round-trip is lossless and the wire shape
    // (ISO string) is identical either way.
    const result = await this.model.updateOne(
      { key },
      { $set: { value, updated_at: new Date() } },
    );
    if (result.matchedCount === 0) return null;
    return this.getSetting(key);
  }

  /** Persists a setting document's fields, mirroring Beanie's `save()`. */
  async saveSetting(
    key: string,
    fields: Partial<SystemSettingSchemaClass>,
  ): Promise<void> {
    await this.model.updateOne({ key }, { $set: fields });
  }

  /**
   * Localized text setting. An empty map is treated as unset, matching
   * `SettingsService.get_localizable_text`.
   */
  async getLocalizableText(
    key: string,
    fallback: Record<string, string>,
  ): Promise<Record<string, string>> {
    const value = await this.getValue<unknown>(key, fallback);
    if (value === null || value === undefined) return fallback;
    if (typeof value === "object" && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      const entries = Object.entries(record).filter(
        ([locale, text]) =>
          ["en", "uk"].includes(locale) && typeof text === "string",
      );
      if (entries.length === 0) return fallback;
      return Object.fromEntries(entries) as Record<string, string>;
    }
    throw new Error(`Setting '${key}' does not contain localized text`);
  }
}
