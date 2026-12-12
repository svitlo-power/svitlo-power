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
  resolveLinkId,
  toObjectId,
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
      .findOne({ chat_id: chatId, bot: botId })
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
      .findOne({ chat_id: chatId, bot: botId })
      .lean<LeanDocument<ChatRequestSchemaClass> | null>()
      .exec();
    if (existing !== null) return;

    await this.chatRequestModel.create({
      chat_id: chatId,
      bot: botId,
      request_date: new Date(),
    });
  }

  /** Moves an approved request into `allowed_chats`. */
  async approveChatRequest(id: string): Promise<void> {
    const request = await this.chatRequestModel
      .findById(id)
      .lean<LeanDocument<ChatRequestSchemaClass> | null>()
      .exec();
    if (request === null) return;

    await this.allowedChatModel.create({
      chat_id: request.chat_id ?? null,
      bot: request.bot,
      approve_date: new Date(),
    });
    await this.chatRequestModel.deleteOne({ _id: request._id });
  }

  /** Drops a rejected request. */
  async rejectChatRequest(id: string): Promise<void> {
    await this.chatRequestModel.deleteOne({ _id: toObjectId(id) });
  }

  /** Turns a disallowed chat back into a pending request. */
  async disallowChat(id: string): Promise<void> {
    const chat = await this.allowedChatModel
      .findById(id)
      .lean<LeanDocument<AllowedChatSchemaClass> | null>()
      .exec();
    if (chat === null) return;

    await this.chatRequestModel.create({
      chat_id: chat.chat_id ?? null,
      bot: chat.bot,
      request_date: new Date(),
    });
    await this.allowedChatModel.deleteOne({ _id: chat._id });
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
