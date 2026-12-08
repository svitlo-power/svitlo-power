import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  MessageDeliveryDocument,
  MessageDeliverySchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model, Types } from "mongoose";
import { documentId, LeanDocument } from "./repository.utils.js";

/** Lifecycle of one delivery attempt, mirroring `MessageDeliveryStatus`. */
export type MessageDeliveryStatus = "pending" | "sent" | "failed" | "retrying";

/** `MessageDelivery` view returned to callers. */
export interface MessageDeliveryRecord {
  id: string;
  deliveryId: string;
  messageId: string;
  channelId: string | null;
  status: MessageDeliveryStatus;
  scheduledAt: Date;
  createdAt: Date;
  sentAt: Date | null;
  error: string | null;
  /** Consecutive failed attempts, so a retry can be bounded. */
  attempts: number;
}

/** Outcome of a claim attempt. */
export type ClaimResult =
  | { claimed: true; delivery: MessageDeliveryRecord }
  | { claimed: false; delivery: MessageDeliveryRecord }
  /** A previous attempt failed and may be claimed again. */
  | { claimed: true; retried: true; delivery: MessageDeliveryRecord };

/**
 * Access to `message_deliveries`.
 *
 * The collection and its **unique `delivery_id` index** belong to the Python
 * back-end (index management stays there until Phase 9), so this repository
 * never creates or declares the index — it only relies on it. `claim` is the
 * whole point: a duplicate-key error is read as "already sent", not as a
 * failure, and the record survives a Redis flush (#227).
 */
@Injectable()
export class MessageDeliveriesRepository {
  constructor(
    @InjectModel("MessageDelivery")
    private readonly model: Model<MessageDeliveryDocument>,
  ) {}

  /**
   * Claims `deliveryId` by inserting a `pending` row.
   *
   * Returns `claimed: false` with the existing row when the unique index
   * rejects the insert, which is the duplicate path the endpoint answers with
   * `200 status: duplicate`. A row left `failed` by an earlier attempt is
   * **not** a duplicate: it is handed back as a retry so a transient Telegram
   * outage or a temporarily token-less bot cannot silently drop a message.
   */
  async claim(data: {
    deliveryId: string;
    messageId: string;
    channelId: string | null;
    scheduledAt: Date;
  }): Promise<ClaimResult> {
    try {
      const created = await this.model.create({
        delivery_id: data.deliveryId,
        message_id: data.messageId,
        channel_id: data.channelId,
        status: "pending",
        scheduled_at: data.scheduledAt,
        created_at: new Date(),
        attempts: 0,
      });
      return {
        claimed: true,
        delivery: toMessageDeliveryRecord(
          created.toObject() as LeanDocument<MessageDeliverySchemaClass>,
        ),
      };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const existing = await this.getByDeliveryId(data.deliveryId);
      if (existing === null) {
        // The index rejected the insert but the row is unreadable: report the
        // original failure rather than claiming a duplicate that cannot be
        // shown to exist.
        throw error;
      }
      if (existing.status !== "failed") {
        return { claimed: false, delivery: existing };
      }
      // A failed row is re-opened rather than duplicated: the unique index
      // stays the only guarantee, and the attempt counter is what keeps a
      // permanently rejected message from being retried forever.
      await this.model.updateOne(
        { delivery_id: data.deliveryId },
        { $set: { status: "pending", error: null } },
      );
      return {
        claimed: true,
        retried: true,
        delivery: { ...existing, status: "pending", error: null },
      };
    }
  }

  async getByDeliveryId(
    deliveryId: string,
  ): Promise<MessageDeliveryRecord | null> {
    const document = await this.model
      .findOne({ delivery_id: deliveryId })
      .lean<LeanDocument<MessageDeliverySchemaClass> | null>()
      .exec();
    return document === null ? null : toMessageDeliveryRecord(document);
  }

  /** Marks a claimed row as sent. */
  async markSent(deliveryId: string, sentAt: Date): Promise<void> {
    await this.model.updateOne(
      { delivery_id: deliveryId },
      { $set: { status: "sent", sent_at: sentAt, error: null } },
    );
  }

  /** Removes delivery ledger rows older than `keepDays`, as `delete_old_data` does. */
  async deleteOldData(keepDays: number): Promise<void> {
    const timeout = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000);
    await this.model.deleteMany({ created_at: { $lt: timeout } });
  }

  /** Ids of delivery rows older than `timeout`, for the shadow deletion list. */
  async findOlderThanIds(timeout: Date): Promise<string[]> {
    const documents = await this.model
      .find({ created_at: { $lt: timeout } })
      .lean<{ _id: Types.ObjectId }[]>()
      .exec();
    return documents.map((document) => String(document._id));
  }

  /**
   * Records a failed attempt, keeping the reason for the operator.
   *
   * The row stays claimable: `claim` re-opens a `failed` row, so the next tick
   * retries it. `attempts` is incremented so a caller can give up on a message
   * that keeps failing instead of retrying it on every tick forever.
   */
  async markFailed(deliveryId: string, error: string): Promise<void> {
    await this.model.updateOne(
      { delivery_id: deliveryId },
      { $set: { status: "failed", error }, $inc: { attempts: 1 } },
    );
  }
}

/**
 * Whether Mongo reported a duplicate key.
 *
 * The driver surfaces code `11000`; the check is on the code rather than the
 * message text, which is localised and can carry the index name.
 */
function isDuplicateKeyError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 11000 || code === 11001;
}

function toMessageDeliveryRecord(
  document: LeanDocument<MessageDeliverySchemaClass>,
): MessageDeliveryRecord {
  return {
    id: documentId(document),
    deliveryId: document.delivery_id,
    // `message_id` is a bare ObjectId on the Python side, never a `Link`, so
    // it is stringified rather than resolved.
    messageId: String(document.message_id),
    channelId: document.channel_id ?? null,
    status: document.status ?? "pending",
    scheduledAt: document.scheduled_at as Date,
    createdAt: document.created_at as Date,
    sentAt: document.sent_at ?? null,
    error: document.error ?? null,
    attempts: document.attempts ?? 0,
  };
}
