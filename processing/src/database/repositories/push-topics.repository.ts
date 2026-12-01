import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  PushTopicDocument,
  PushTopicSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import { documentId, LeanDocument } from "./repository.utils.js";

/** `PushTopic` view. */
export interface PushTopicRecord {
  id: string;
  key: string;
  name: Record<string, string>;
  description: Record<string, string>;
  enabled: boolean;
  order: number;
}

/**
 * Access to `push_topics`.
 *
 * Mirrors `PushTopicsRepository` from `shared/python/shared/repositories/
 * implementations/push_topics.py`. Every list is ordered by `order`, ascending.
 */
@Injectable()
export class PushTopicsRepository {
  constructor(
    @InjectModel("PushTopic")
    private readonly model: Model<PushTopicDocument>,
  ) {}

  /** Admin listing: every topic, `order`-sorted. Not paginated. */
  async getAllTopics(): Promise<PushTopicRecord[]> {
    const documents = await this.model
      .find()
      .sort({ order: 1 })
      .lean<LeanDocument<PushTopicSchemaClass>[]>()
      .exec();
    return documents.map(toPushTopicRecord);
  }

  async getEnabledTopics(): Promise<PushTopicRecord[]> {
    const documents = await this.model
      .find({ enabled: true })
      .sort({ order: 1 })
      .lean<LeanDocument<PushTopicSchemaClass>[]>()
      .exec();
    return documents.map(toPushTopicRecord);
  }

  async getTopic(key: string): Promise<PushTopicRecord | null> {
    const document = await this.model
      .findOne({ key })
      .lean<LeanDocument<PushTopicSchemaClass> | null>()
      .exec();
    return document === null ? null : toPushTopicRecord(document);
  }

  async addTopic(
    topic: Omit<PushTopicSchemaClass, "_id">,
  ): Promise<PushTopicRecord> {
    const created = await this.model.create(topic);
    return toPushTopicRecord(
      created.toObject() as LeanDocument<PushTopicSchemaClass>,
    );
  }

  /** Whether a topic with `key` existed and was updated. */
  async setEnabled(key: string, enabled: boolean): Promise<boolean> {
    const result = await this.model.updateOne({ key }, { $set: { enabled } });
    return result.matchedCount > 0;
  }
}

function toPushTopicRecord(
  document: LeanDocument<PushTopicSchemaClass>,
): PushTopicRecord {
  return {
    id: documentId(document),
    key: document.key,
    name: document.name ?? {},
    description: document.description ?? {},
    enabled: document.enabled,
    order: document.order,
  };
}
