import type { MessageChannel } from "./message-channels.js";

/**
 * Where a message goes, and the credentials that channel needs.
 *
 * A target is deliberately **channel-specific and self-contained**: the sender
 * never reaches into a repository for a token, so adding a channel means adding
 * a target variant rather than teaching every sender about every credential
 * store.
 */
export interface TelegramTarget {
  channel: "telegram";
  /** Bot token, resolved by the caller from the `bots` collection. */
  botToken: string;
  /** Telegram chat id. */
  chatId: string;
}

/**
 * Every target the Processor can deliver to.
 *
 * Push is the next variant: a push target carries device tokens or a topic
 * rather than a chat id, and the content it is handed is the same rendered
 * message.
 */
export type MessageTarget = TelegramTarget;

/**
 * A channel a rendered message can be delivered to.
 *
 * The seam exists because delivery is not Telegram-specific: the same generated
 * content is expected to go to push. Keeping the interface narrow — hand over a
 * target and content — means a second channel is a new implementation plus a
 * registry entry, with no change to the delivery path.
 */
export interface MessageSender<TTarget extends MessageTarget = MessageTarget> {
  /** Which channel this implementation serves. */
  readonly channel: MessageChannel;

  /**
   * Delivers `content` to `target`.
   *
   * Resolves on success and **throws** on failure: the caller has to know
   * whether to mark the delivery sent, so a falsy return is not a usable
   * signal.
   */
  send(target: TTarget, content: string): Promise<void>;
}

/**
 * A delivery attempt the target channel rejected.
 *
 * Carries the upstream `status` where the channel has one (Telegram does), so
 * the endpoint can answer `502` with it and the back-end can tell a rejected
 * message from an unreachable Processor.
 */
export class MessageSendError extends Error {
  constructor(
    readonly channel: MessageChannel,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "MessageSendError";
  }
}
