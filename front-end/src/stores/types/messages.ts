import { MessageEdit, ObjectId } from "../../schemas";
import { BaseEditableState, BaseResponse } from "./base";

export type BaseServerMessageListItem = {
  id?: ObjectId;
  name: string;
  stations: ObjectId[];
  lastSentTime: Date;
  enabled: boolean;
  /**
   * Phase 6.1 delivery gate: `true` means the Processing service renders and
   * delivers this message, `false` means the legacy Python generator does.
   */
  migrated: boolean;
};

export type BaseServerMessageItem = BaseServerMessageListItem & {
  channelId: string;
  messageTemplate: string;
  shouldSendTemplate: string;
  timeoutTemplate: string;
  botId: ObjectId;
};

type MessageDetailsItem = {
  channelName: string;
  botName: string;
};

export type ServerMessageListItem = BaseServerMessageListItem &
  MessageDetailsItem & {
    changed: boolean;
  };

export type ServerMessageItem = BaseServerMessageItem & MessageDetailsItem;

export type TemplatePreview = {
  shouldSend: boolean;
  timeout: number;
  message: string;
  nextSendTime: Date;
  data?: Record<string, unknown>;
};

export type TemplatePreviewResponse = BaseResponse & TemplatePreview;

export type TemplatePreviewRequest = Omit<
  BaseServerMessageItem,
  "id" | "name" | "lastSentTime" | "enabled" | "migrated"
> & {
  id?: ObjectId;
  /**
   * Whether the content is authored as JavaScript. The back-end routes the
   * preview on it, so a legacy message being rewritten renders through the
   * Processor before it is saved.
   */
  migrated?: boolean;
};

export type MessagesState = BaseEditableState & {
  messages: Array<ServerMessageListItem>;
  editingMessage?: MessageEdit;
  templatePreview?: TemplatePreview;
  loadingPreview: boolean;
  previewError?: string;
  changed: boolean;
};

export type SaveMessageResponse = {
  success: boolean;
  id: number;
};
