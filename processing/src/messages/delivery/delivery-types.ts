/** Input of one delivery, whatever asked for it. */
export interface DeliverInput {
  /** Back-end-computed, or job-computed, sha256 prefix of the tick. */
  deliveryId: string;
  /** Message definition id; only supplies the `last_sent_time` stamp. */
  messageId?: string;
  /** Bot document id whose token sends. */
  botId: string;
  /** Telegram chat id. */
  channelId: string;
  /** Already-rendered body. */
  content: string;
  /** ISO-8601 tick the `deliveryId` was computed from. */
  scheduledAt: string;
}

/** What a delivery attempt tells the caller. */
export interface DeliverOutcome {
  success: boolean;
  deliveryId: string;
  /** `duplicate` is not an error. */
  status: "sent" | "duplicate";
  lastSentTime: string;
}
