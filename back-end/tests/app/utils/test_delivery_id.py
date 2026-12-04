"""Tests for app/utils/delivery_id.py."""
from datetime import datetime, timedelta, timezone

from app.utils.delivery_id import DELIVERY_ID_LENGTH, compute_delivery_id


SCHEDULED_AT = datetime(2026, 12, 4, 19, 0, 0, tzinfo=timezone.utc)


class TestComputeDeliveryId:
    def test_is_a_16_char_hex_prefix(self):
        delivery_id = compute_delivery_id("template", "42", SCHEDULED_AT)

        assert len(delivery_id) == DELIVERY_ID_LENGTH
        assert all(char in "0123456789abcdef" for char in delivery_id)

    def test_is_stable(self):
        first = compute_delivery_id("template", "42", SCHEDULED_AT)
        second = compute_delivery_id("template", "42", SCHEDULED_AT)

        assert first == second

    def test_the_same_instant_in_another_offset_hashes_the_same(self):
        # A tick is one instant; the offset it was expressed in must not create
        # a second delivery record for it.
        other_offset = SCHEDULED_AT.astimezone(
            timezone(timedelta(hours=2))
        )

        assert compute_delivery_id("template", "42", other_offset) == (
            compute_delivery_id("template", "42", SCHEDULED_AT)
        )

    def test_a_different_tick_hashes_differently(self):
        later = SCHEDULED_AT + timedelta(seconds=300)

        assert compute_delivery_id("template", "42", later) != (
            compute_delivery_id("template", "42", SCHEDULED_AT)
        )

    def test_a_different_recipient_hashes_differently(self):
        assert compute_delivery_id("template", "43", SCHEDULED_AT) != (
            compute_delivery_id("template", "42", SCHEDULED_AT)
        )

    def test_a_different_message_hashes_differently(self):
        assert compute_delivery_id("other", "42", SCHEDULED_AT) != (
            compute_delivery_id("template", "42", SCHEDULED_AT)
        )

    def test_the_separator_prevents_field_collisions(self):
        # Plain concatenation would let `("ab", "c")` and `("a", "bc")` hash
        # identically, so two different messages could share one record and one
        # of them would be silently dropped as a duplicate.
        left = compute_delivery_id("ab", "c", SCHEDULED_AT)
        right = compute_delivery_id("a", "bc", SCHEDULED_AT)

        assert left != right

    def test_param_order_does_not_change_the_id(self):
        first = compute_delivery_id(
            "template", "42", SCHEDULED_AT, {"a": 1, "b": 2}
        )
        second = compute_delivery_id(
            "template", "42", SCHEDULED_AT, {"b": 2, "a": 1}
        )

        assert first == second

    def test_different_params_hash_differently(self):
        first = compute_delivery_id(
            "template", "42", SCHEDULED_AT, {"a": 1}
        )
        second = compute_delivery_id(
            "template", "42", SCHEDULED_AT, {"a": 2}
        )

        assert first != second

    def test_absent_params_match_empty_params(self):
        assert compute_delivery_id("template", "42", SCHEDULED_AT) == (
            compute_delivery_id("template", "42", SCHEDULED_AT, {})
        )