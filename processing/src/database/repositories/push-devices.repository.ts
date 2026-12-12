import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  PushDeviceDocument,
  PushDeviceSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import { documentId, LeanDocument, toObjectId } from "./repository.utils.js";

/** `PushDevice` view. */
export interface PushDeviceRecord {
  id: string;
  token: string;
  platform: "android" | "ios" | "web";
  language: string;
  enabled: boolean;
  disabledTopics: string[];
  /** Empty means every building. */
  buildingIds: string[];
  appVersion: string | null;
  createdAt: Date;
  lastSeen: Date;
}

/**
 * Access to `push_devices`.
 *
 * Mirrors `PushDevicesRepository` from `shared/python/shared/repositories/
 * implementations/push_devices.py`.
 *
 * `_topicQuery` reproduces the legacy filter exactly: `$ne` on an array field
 * matches documents where **no** element equals the value, so an opted-out
 * device is excluded while a device with no `disabled_topics` at all is
 * included.
 */
@Injectable()
export class PushDevicesRepository {
  constructor(
    @InjectModel("PushDevice")
    private readonly model: Model<PushDeviceDocument>,
  ) {}

  async getDevice(token: string): Promise<PushDeviceRecord | null> {
    const document = await this.model
      .findOne({ token })
      .lean<LeanDocument<PushDeviceSchemaClass> | null>()
      .exec();
    return document === null ? null : toPushDeviceRecord(document);
  }

  async getDeviceById(deviceId: string): Promise<PushDeviceRecord | null> {
    const document = await this.model
      .findById(deviceId)
      .lean<LeanDocument<PushDeviceSchemaClass> | null>()
      .exec();
    return document === null ? null : toPushDeviceRecord(document);
  }

  async saveDevice(
    device: Partial<PushDeviceSchemaClass> & { _id?: unknown },
  ): Promise<PushDeviceRecord> {
    const { _id, ...rest } = device;
    if (_id === undefined) {
      const created = await this.model.create(rest);
      return toPushDeviceRecord(
        created.toObject() as LeanDocument<PushDeviceSchemaClass>,
      );
    }
    const document = await this.model
      .findByIdAndUpdate(_id, { $set: rest }, { returnDocument: "after" })
      .lean<LeanDocument<PushDeviceSchemaClass> | null>()
      .exec();
    // `saveDevice` is only called for devices that already exist.
    return toPushDeviceRecord(document as LeanDocument<PushDeviceSchemaClass>);
  }

  async deleteDevice(token: string): Promise<boolean> {
    const result = await this.model.deleteOne({ token });
    return result.deletedCount > 0;
  }

  async deleteDeviceById(deviceId: string): Promise<boolean> {
    const result = await this.model.deleteOne({ _id: toObjectId(deviceId) });
    return result.deletedCount > 0;
  }

  async deleteDevices(tokens: string[]): Promise<number> {
    if (tokens.length === 0) return 0;
    const result = await this.model.deleteMany({ token: { $in: tokens } });
    return result.deletedCount;
  }

  /** Tokens of enabled devices; sending needs nothing else. */
  async getEnabledTokens(): Promise<string[]> {
    return this.findTokens({ enabled: true });
  }

  /** Tokens of enabled devices that have not opted out of `topic`. */
  async getTopicTokens(topic: string): Promise<string[]> {
    return this.findTokens(topicQuery(topic));
  }

  async countTopicDevices(topic: string): Promise<number> {
    return this.model.countDocuments(topicQuery(topic));
  }

  async getAllDevices(): Promise<PushDeviceRecord[]> {
    const documents = await this.model
      .find()
      .sort({ last_seen: -1 })
      .lean<LeanDocument<PushDeviceSchemaClass>[]>()
      .exec();
    return documents.map(toPushDeviceRecord);
  }

  private async findTokens(filter: Record<string, unknown>): Promise<string[]> {
    const documents = await this.model
      .find(filter)
      .select({ token: 1 })
      .lean<Pick<PushDeviceSchemaClass, "token">[]>()
      .exec();
    return documents.map((document) => document.token);
  }
}

function topicQuery(topic: string): Record<string, unknown> {
  return { enabled: true, disabled_topics: { $ne: topic } };
}

function toPushDeviceRecord(
  document: LeanDocument<PushDeviceSchemaClass>,
): PushDeviceRecord {
  return {
    id: documentId(document),
    token: document.token,
    platform: document.platform,
    language: document.language,
    enabled: document.enabled,
    disabledTopics: document.disabled_topics ?? [],
    buildingIds: (document.buildings ?? []).map((id) => String(id)),
    appVersion: document.app_version ?? null,
    createdAt: document.created_at,
    lastSeen: document.last_seen,
  };
}
