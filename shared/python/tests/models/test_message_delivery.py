"""Tests for shared/models/message_delivery.py."""
from datetime import datetime, timezone

from beanie import PydanticObjectId

from shared.models.message_delivery import MessageDelivery, MessageDeliveryStatus


class TestMessageDeliveryStatus:
    def test_statuses(self):
        assert MessageDeliveryStatus.PENDING.value == "pending"
        assert MessageDeliveryStatus.SENT.value == "sent"
        assert MessageDeliveryStatus.FAILED.value == "failed"
        assert MessageDeliveryStatus.RETRYING.value == "retrying"


class TestMessageDeliveryFields:
    def test_has_delivery_id_field(self):
        assert "delivery_id" in MessageDelivery.model_fields

    def test_has_message_id_field(self):
        assert "message_id" in MessageDelivery.model_fields

    def test_has_channel_id_field(self):
        assert "channel_id" in MessageDelivery.model_fields

    def test_channel_id_defaults_none(self):
        assert MessageDelivery.model_fields["channel_id"].default is None

    def test_has_status_field(self):
        assert "status" in MessageDelivery.model_fields

    def test_status_defaults_pending(self):
        # A row is inserted to *claim* a delivery, so it starts out pending.
        assert (
            MessageDelivery.model_fields["status"].default
            is MessageDeliveryStatus.PENDING
        )

    def test_has_scheduled_at_field(self):
        assert "scheduled_at" in MessageDelivery.model_fields

    def test_has_created_at_field(self):
        assert "created_at" in MessageDelivery.model_fields

    def test_has_sent_at_field(self):
        assert "sent_at" in MessageDelivery.model_fields

    def test_sent_at_defaults_none(self):
        assert MessageDelivery.model_fields["sent_at"].default is None

    def test_has_error_field(self):
        assert "error" in MessageDelivery.model_fields

    def test_error_defaults_none(self):
        assert MessageDelivery.model_fields["error"].default is None

    def test_has_attempts_field(self):
        assert "attempts" in MessageDelivery.model_fields

    def test_attempts_defaults_zero(self):
        # A failed row is re-opened by `claim`, so the counter is what bounds a
        # retry instead of attempting a permanently rejected message every tick.
        assert MessageDelivery.model_fields["attempts"].default == 0


class TestMessageDeliverySettings:
    def test_settings_name(self):
        assert MessageDelivery.Settings.name == "message_deliveries"

    def test_delivery_id_index_is_unique(self):
        # The unique index is the idempotency guarantee: a duplicate insert has
        # to fail so the Processor can read it as "already sent" (#227).
        index = MessageDelivery.Settings.indexes[0]
        assert index.document["key"] == {"delivery_id": 1}
        assert index.document["unique"] is True
        assert len(MessageDelivery.Settings.indexes) == 1


class TestMessageDeliveryConstruction:
    def test_defaults_are_applied(self):
        delivery = MessageDelivery(
            delivery_id="abc123",
            message_id=PydanticObjectId(),
        )

        assert delivery.status is MessageDeliveryStatus.PENDING
        assert delivery.sent_at is None
        assert delivery.error is None
        assert delivery.channel_id is None
        assert isinstance(delivery.scheduled_at, datetime)
        assert isinstance(delivery.created_at, datetime)

    def test_scheduled_at_is_stored_verbatim(self):
        # `delivery_id` is computed from this exact value, so it must not be
        # normalised on the way in.
        scheduled_at = datetime(2026, 12, 4, 19, 0, 0, tzinfo=timezone.utc)

        delivery = MessageDelivery(
            delivery_id="abc123",
            message_id=PydanticObjectId(),
            scheduled_at=scheduled_at,
        )

        assert delivery.scheduled_at == scheduled_at

    def test_str_representation(self):
        delivery = MessageDelivery(
            delivery_id="abc123",
            message_id=PydanticObjectId(),
            channel_id="42",
        )

        text = str(delivery)

        assert "abc123" in text
        assert "42" in text
        assert "pending" in text