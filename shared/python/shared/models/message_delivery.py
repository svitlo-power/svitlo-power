from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from beanie import Document, PydanticObjectId
from pydantic import Field
from pymongo import ASCENDING, IndexModel


class MessageDeliveryStatus(str, Enum):
    """Lifecycle of one delivery attempt.

    `pending` is the row the Processor inserts to claim a `delivery_id`; the
    unique index is what makes the claim exclusive. `retrying` marks a row a
    later tick is expected to try again, `sent` a completed send and `failed` a
    send that will not be retried on its own.
    """

    PENDING = "pending"
    SENT = "sent"
    FAILED = "failed"
    RETRYING = "retrying"


class MessageDelivery(Document):
    """Idempotency ledger for Processor-owned message delivery (Phase 6.6).

    One row per `(message, scheduled tick)` pair. The Processor inserts the row
    to claim the delivery and relies on the unique `delivery_id` index to
    detect a duplicate: a duplicate-key error means "already sent", not a
    failure, and it survives a Redis flush — which is why this lives in Mongo
    rather than in the lease namespace.

    Owned by the Python back-end, which also owns the index (index management
    stays here until Phase 9). The Processor only relies on it.

    Retention is deliberately not implemented: `MaintenanceService` prunes
    `station_data` and `ext_data` only. A row must outlive any tick the legacy
    sender could still re-send, so any future cleanup has to keep at least
    `STATISTIC_KEEP_DAYS` of history.
    """

    delivery_id: str
    message_id: PydanticObjectId
    channel_id: Optional[str] = None
    status: MessageDeliveryStatus = MessageDeliveryStatus.PENDING
    scheduled_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    sent_at: Optional[datetime] = None
    error: Optional[str] = None

    class Settings:
        name = "message_deliveries"
        indexes = [
            IndexModel([("delivery_id", ASCENDING)], unique=True),
        ]

    def __str__(self):
        return (
            f"MessageDelivery(delivery_id='{self.delivery_id}', "
            f"message_id={self.message_id}, channel_id='{self.channel_id}', "
            f"status={self.status.value}, scheduled_at={self.scheduled_at}, "
            f"sent_at={self.sent_at})"
        )