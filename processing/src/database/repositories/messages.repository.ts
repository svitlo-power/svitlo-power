import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isObjectId } from "@svitlo-power/shared-typescript";
import {
  MessageDocument,
  MessageSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import {
  documentId,
  LeanDocument,
  resolveLinkId,
  resolveLinkIds,
} from "./repository.utils.js";

/** `Message` view with its Beanie `Link` fields resolved. */
export interface MessageRecord {
  id: string;
  channelId: string | null;
  name: string | null;
  messageTemplate: string | null;
  shouldSendTemplate: string | null;
  timeoutTemplate: string | null;
  templateMacros: string | null;
  botId: string | null;
  lastSentTime: Date | null;
  enabled: boolean;
  language: string | null;
  stationIds: string[];
  /** Phase 6.1 delivery gate; `false` when the field is absent. */
  migrated: boolean;
}

/**
 * Access to `messages`.
 *
 * Mirrors `MessagesRepository` from `back-end/app/repositories/implementations/
 * messages.py`. The list route is **not paginated**: `all` selects between `{}`
 * and `{ enabled: true }`.
 */
@Injectable()
export class MessagesRepository {
  constructor(
    @InjectModel("Message")
    private readonly model: Model<MessageDocument>,
  ) {}

  /**
   * Loads messages, optionally narrowed to one delivery owner.
   *
   * `migrated` is the Phase 6.1 delivery gate: the Processor delivers
   * `migrated=true` and the legacy `periodic_send` only `migrated=false`, so
   * exactly one sender is live for any given message (#227). `undefined`
   * returns both, which is what the admin list route wants.
   */
  async getMessages(all = false, migrated?: boolean): Promise<MessageRecord[]> {
    const filter: Record<string, unknown> = all ? {} : { enabled: true };
    if (migrated !== undefined) filter.migrated = migrated;

    const documents = await this.model
      .find(filter)
      .lean<LeanDocument<MessageSchemaClass>[]>()
      .exec();
    return documents.map(toMessageRecord);
  }

  async getMessage(messageId: string): Promise<MessageRecord | null> {
    if (!isObjectId(messageId)) return null;
    const document = await this.model
      .findById(messageId)
      .lean<LeanDocument<MessageSchemaClass> | null>()
      .exec();
    return document === null ? null : toMessageRecord(document);
  }

  /** Sets `enabled`; false when the message is absent or malformed. */
  async saveState(messageId: string, state: boolean): Promise<boolean> {
    if (!isObjectId(messageId)) return false;
    const result = await this.model.updateOne(
      { _id: messageId },
      { $set: { enabled: state } },
    );
    return result.matchedCount > 0;
  }

  /** Deletes a message; false when absent or malformed. */
  async delete(messageId: string): Promise<boolean> {
    if (!isObjectId(messageId)) return false;
    const result = await this.model.deleteOne({ _id: messageId });
    return result.deletedCount > 0;
  }

  /**
   * Creates a message.
   *
   * `botId` and `stationIds` are the wire spellings of the legacy `bot_id` and
   * `stations` keys, which the Python repository translated into `Link` values
   * before saving.
   */
  async create(data: Partial<MessageSchemaClass>): Promise<MessageRecord> {
    const created = await this.model.create(data);
    return toMessageRecord(
      created.toObject() as LeanDocument<MessageSchemaClass>,
    );
  }

  async update(
    messageId: string,
    data: Partial<MessageSchemaClass>,
  ): Promise<MessageRecord | null> {
    const document = await this.model
      .findByIdAndUpdate(messageId, { $set: data }, { returnDocument: "after" })
      .lean<LeanDocument<MessageSchemaClass> | null>()
      .exec();
    return document === null ? null : toMessageRecord(document);
  }

  /** Stamps `last_sent_time` with the current time. */
  async setLastSent(messageId: string): Promise<void> {
    await this.model.updateOne(
      { _id: messageId },
      { $set: { last_sent_time: new Date() } },
    );
  }
}

function toMessageRecord(
  document: LeanDocument<MessageSchemaClass>,
): MessageRecord {
  return {
    id: documentId(document),
    channelId: document.channel_id ?? null,
    name: document.name ?? null,
    messageTemplate: document.message_template ?? null,
    shouldSendTemplate: document.should_send_template ?? null,
    timeoutTemplate: document.timeout_template ?? null,
    templateMacros: document.template_macros ?? null,
    botId: resolveLinkId(document.bot),
    lastSentTime: document.last_sent_time ?? null,
    enabled: document.enabled ?? true,
    language: document.language ?? null,
    stationIds: resolveLinkIds(document.stations),
    migrated: document.migrated === true,
  };
}
