import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isObjectId } from "@svitlo-power/shared-typescript";
import {
  AllowedChatDocument,
  AllowedChatSchemaClass,
  ChatRequestDocument,
  ChatRequestSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import {
  documentId,
  LeanDocument,
  linkMatch,
  resolveLinkId,
  toLinkRef,
} from "./repository.utils.js";

/** `AllowedChat` view; `botId` is the resolved Beanie `Link`. */
export interface AllowedChatRecord {
  id: string;
  chatId: string | null;
  botId: string | null;
  approveDate: Date;
}

/** `ChatRequest` view; `botId` is the resolved Beanie `Link`. */
export interface ChatRequestRecord {
  id: string;
  chatId: string | null;
  botId: string | null;
  requestDate: Date;
}

/**
 * Access to `allowed_chats` and `chat_requests`.
 *
 * Mirrors `ChatsRepository` from `back-end/app/repositories/implementations/
 * chats.py`. Both list routes are **not paginated**.
 *
 * Approve/reject/disallow move a chat between the two collections rather than
 * deleting it, which is why they are modelled as moves here.
 */
@Injectable()
export class ChatsRepository {
  constructor(
    @InjectModel("AllowedChat")
    private readonly allowedChatModel: Model<AllowedChatDocument>,
    @InjectModel("ChatRequest")
    private readonly chatRequestModel: Model<ChatRequestDocument>,
  ) {}

  async getChatRequests(): Promise<ChatRequestRecord[]> {
    const documents = await this.chatRequestModel
      .find()
      .lean<LeanDocument<ChatRequestSchemaClass>[]>()
      .exec();
    return documents.map(toChatRequestRecord);
  }

  async getAllowedChats(): Promise<AllowedChatRecord[]> {
    const documents = await this.allowedChatModel
      .find()
      .lean<LeanDocument<AllowedChatSchemaClass>[]>()
      .exec();
    return documents.map(toAllowedChatRecord);
  }

  /** One allowed chat by id, or null when absent or malformed. */
  async getAllowedChat(id: string): Promise<AllowedChatRecord | null> {
    if (!isObjectId(id)) return null;
    const document = await this.allowedChatModel
      .findById(id)
      .lean<LeanDocument<AllowedChatSchemaClass> | null>()
      .exec();
    return document === null ? null : toAllowedChatRecord(document);
  }

  /** One chat request by id, or null when absent. */
  async getChatRequest(id: string): Promise<ChatRequestRecord | null> {
    if (!isObjectId(id)) return null;
    const document = await this.chatRequestModel
      .findById(id)
      .lean<LeanDocument<ChatRequestSchemaClass> | null>()
      .exec();
    return document === null ? null : toChatRequestRecord(document);
  }

  /** Whether this chat is already allowed for the given bot. */
  async getIsChatAllowed(chatId: string, botId: string): Promise<boolean> {
    const document = await this.allowedChatModel
      .findOne({ chat_id: chatId, ...linkMatch("bot", botId) })
      .lean<LeanDocument<AllowedChatSchemaClass> | null>()
      .exec();
    return document !== null;
  }

  /**
   * Records a chat request unless one already exists for the pair.
   *
   * The legacy code checks `ChatRequest` against the *chat id and bot* but
   * builds the query from `AllowedChat` attributes; the field names are
   * identical, so the behaviour is the same and is reproduced as written.
   */
  async addChatRequest(chatId: string, botId: string): Promise<void> {
    const existing = await this.chatRequestModel
      .findOne({ chat_id: chatId, ...linkMatch("bot", botId) })
      .lean<LeanDocument<ChatRequestSchemaClass> | null>()
      .exec();
    if (existing !== null) return;

    await this.chatRequestModel.create({
      chat_id: chatId,
      bot: toLinkRef("bots", botId),
      request_date: new Date(),
    });
  }

  /** Creates an allowed chat directly; returns the new record. */
  async createAllowedChat(
    chatId: string,
    botId: string,
  ): Promise<AllowedChatRecord> {
    const created = await this.allowedChatModel.create({
      chat_id: chatId,
      bot: toLinkRef("bots", botId),
      approve_date: new Date(),
    });
    return toAllowedChatRecord(
      created.toObject() as LeanDocument<AllowedChatSchemaClass>,
    );
  }

  /** Deletes an allowed chat; false when absent or malformed. */
  async deleteAllowedChat(id: string): Promise<boolean> {
    if (!isObjectId(id)) return false;
    const result = await this.allowedChatModel.deleteOne({ _id: id });
    return result.deletedCount > 0;
  }

  /**
   * Moves an approved request into `allowed_chats`.
   *
   * Returns the new allowed-chat id, or null when the request is absent.
   */
  async approveChatRequest(id: string): Promise<string | null> {
    if (!isObjectId(id)) return null;
    const request = await this.chatRequestModel
      .findById(id)
      .lean<LeanDocument<ChatRequestSchemaClass> | null>()
      .exec();
    if (request === null) return null;

    const botId = resolveLinkId(request.bot);
    // Normalize on copy when resolvable: a bare-ObjectId row (pre-DBRef
    // writes) would otherwise propagate a shape Beanie cannot resolve on
    // rollback reads. When unresolvable, copy the stored value verbatim
    // (legacy behavior): writing a fresh null would produce a row the
    // required Python `Link[Bot]` field cannot even validate on rollback
    // reads, whereas verbatim is never worse than the source row.
    const bot = botId === null ? request.bot : toLinkRef("bots", botId);
    const created = await this.allowedChatModel.create({
      chat_id: request.chat_id ?? null,
      bot,
      approve_date: new Date(),
    });
    await this.chatRequestModel.deleteOne({ _id: request._id });
    return documentId(
      created.toObject() as LeanDocument<AllowedChatSchemaClass>,
    );
  }

  /** Drops a rejected request; false when absent or malformed. */
  async rejectChatRequest(id: string): Promise<boolean> {
    if (!isObjectId(id)) return false;
    const result = await this.chatRequestModel.deleteOne({ _id: id });
    return result.deletedCount > 0;
  }

  /**
   * Turns a disallowed chat back into a pending request.
   *
   * Returns the new request id, or null when the allowed chat is absent.
   */
  async disallowChat(id: string): Promise<string | null> {
    if (!isObjectId(id)) return null;
    const chat = await this.allowedChatModel
      .findById(id)
      .lean<LeanDocument<AllowedChatSchemaClass> | null>()
      .exec();
    if (chat === null) return null;

    const botId = resolveLinkId(chat.bot);
    // Normalize on copy when resolvable, verbatim otherwise — see
    // approveChatRequest.
    const bot = botId === null ? chat.bot : toLinkRef("bots", botId);
    const created = await this.chatRequestModel.create({
      chat_id: chat.chat_id ?? null,
      bot,
      request_date: new Date(),
    });
    await this.allowedChatModel.deleteOne({ _id: chat._id });
    return documentId(
      created.toObject() as LeanDocument<ChatRequestSchemaClass>,
    );
  }
}

function toAllowedChatRecord(
  document: LeanDocument<AllowedChatSchemaClass>,
): AllowedChatRecord {
  return {
    id: documentId(document),
    chatId: document.chat_id ?? null,
    botId: resolveLinkId(document.bot),
    approveDate: document.approve_date,
  };
}

function toChatRequestRecord(
  document: LeanDocument<ChatRequestSchemaClass>,
): ChatRequestRecord {
  return {
    id: documentId(document),
    chatId: document.chat_id ?? null,
    botId: resolveLinkId(document.bot),
    requestDate: document.request_date,
  };
}
