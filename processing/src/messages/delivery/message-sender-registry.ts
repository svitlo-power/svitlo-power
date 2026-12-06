import { Inject, Injectable, Logger } from "@nestjs/common";
import { MESSAGE_SENDERS } from "../../tokens.js";
import type { MessageChannel } from "./message-channels.js";
import type { MessageSender, MessageTarget } from "./message-sender.js";

/**
 * Resolves the sender for a channel.
 *
 * A registry rather than a `switch`, so adding push is one provider entry: the
 * delivery path asks for a channel and does not change. It fails loudly for an
 * unregistered channel instead of falling back to a default, because silently
 * sending a push target down the Telegram path would be a data leak.
 */
@Injectable()
export class MessageSenderRegistry {
  private readonly logger = new Logger(MessageSenderRegistry.name);
  private readonly byChannel: Map<MessageChannel, MessageSender>;

  constructor(
    @Inject(MESSAGE_SENDERS)
    senders: MessageSender[],
  ) {
    this.byChannel = new Map(senders.map((sender) => [sender.channel, sender]));
    this.logger.log(
      `Message channels registered: ${[...this.byChannel.keys()].join(", ") || "none"}`,
    );
  }

  /** The channels this process can deliver to. */
  get channels(): MessageChannel[] {
    return [...this.byChannel.keys()];
  }

  supports(channel: MessageChannel): boolean {
    return this.byChannel.has(channel);
  }

  /** The sender for `channel`, or a `TypeError` when none is registered. */
  senderFor<TTarget extends MessageTarget>(
    channel: MessageChannel,
  ): MessageSender<TTarget> {
    const sender = this.byChannel.get(channel);
    if (!sender) {
      throw new TypeError(
        `no message sender registered for channel '${channel}'`,
      );
    }
    return sender as MessageSender<TTarget>;
  }
}
