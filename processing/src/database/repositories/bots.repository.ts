import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isObjectId } from "@svitlo-power/shared-typescript";
import {
  BotDocument,
  BotSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import { documentId, LeanDocument } from "./repository.utils.js";

/** `Bot` view returned by the internal API. */
export interface BotRecord {
  id: string;
  token: string | null;
  enabled: boolean;
  hookEnabled: boolean;
}

/**
 * Read/write access to `bots`.
 *
 * Mirrors `BotsRepository` from `back-end/app/repositories/implementations/
 * bots.py`. The list route is **not paginated**: `all` selects between `{}` and
 * `{ enabled: true }`.
 */
@Injectable()
export class BotsRepository {
  constructor(
    @InjectModel("Bot")
    private readonly model: Model<BotDocument>,
  ) {}

  /** Lists bots, enabled-only unless `all` is set. */
  async getBots(all: boolean): Promise<BotRecord[]> {
    const documents = await this.model
      .find(all ? {} : { enabled: true })
      .lean<LeanDocument<BotSchemaClass>[]>()
      .exec();
    return documents.map(toBotRecord);
  }

  /** Single bot, or `null` when the id does not exist or is malformed. */
  async getBot(botId: string): Promise<BotRecord | null> {
    if (!isObjectId(botId)) return null;
    const document = await this.model
      .findById(botId)
      .lean<LeanDocument<BotSchemaClass> | null>()
      .exec();
    return document === null ? null : toBotRecord(document);
  }

  async createBot(data: Partial<BotSchemaClass>): Promise<BotRecord> {
    const created = await this.model.create(data);
    return toBotRecord(created.toObject() as LeanDocument<BotSchemaClass>);
  }

  /** Applies `data` and returns the updated bot, or `null` when absent. */
  async updateBot(
    botId: string,
    data: Partial<BotSchemaClass>,
  ): Promise<BotRecord | null> {
    const document = await this.model
      .findByIdAndUpdate(botId, { $set: data }, { returnDocument: "after" })
      .lean<LeanDocument<BotSchemaClass> | null>()
      .exec();
    return document === null ? null : toBotRecord(document);
  }

  /** Deletes a bot; false when absent or malformed. */
  async deleteBot(botId: string): Promise<boolean> {
    if (!isObjectId(botId)) return false;
    const result = await this.model.deleteOne({ _id: botId });
    return result.deletedCount > 0;
  }

  /** Telegram webhook state; `false` when the bot is missing. */
  async getIsHookEnabled(botId: string): Promise<boolean> {
    const document = await this.model
      .findById(botId)
      .lean<LeanDocument<BotSchemaClass> | null>()
      .exec();
    return document === null ? false : document.hook_enabled;
  }
}

function toBotRecord(document: LeanDocument<BotSchemaClass>): BotRecord {
  return {
    id: documentId(document),
    token: document.token ?? null,
    enabled: document.enabled,
    hookEnabled: document.hook_enabled,
  };
}
