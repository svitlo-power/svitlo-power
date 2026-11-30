"""Tests for the Phase 5 snapshot refresh trigger contract."""
import pytest

from shared.services.dashboard_snapshot.triggers import (
    REFRESH_REASONS,
    SNAPSHOT_REFRESH_CHANNEL,
    build_refresh_notification,
)


class TestSnapshotRefreshChannel:
    def test_channel_is_versioned_and_separate_from_the_invalidation_channel(self):
        # Overloading `cache:dashboard:v1:invalidations` would make a rebuild
        # trigger look like a snapshot publication to every BFF.
        assert SNAPSHOT_REFRESH_CHANNEL == "processing:triggers:snapshot-refresh"
        assert SNAPSHOT_REFRESH_CHANNEL != "cache:dashboard:v1:invalidations"

    def test_reasons_match_the_processing_trigger_endpoint(self):
        assert REFRESH_REASONS == (
            "config-change",
            "settings-change",
            "buildings-change",
            "station-change",
            "outages-change",
            "cache-miss",
        )


class TestBuildRefreshNotification:
    def test_payload_carries_reason_and_source(self):
        assert build_refresh_notification("buildings-change") == {
            "reason": "buildings-change",
            "source": "back-end",
        }

    def test_payload_carries_only_reason_and_source(self):
        # The payload is a hint, never state: Processing re-reads MongoDB, so a
        # section list would be a second source of truth with no consumer.
        assert build_refresh_notification("buildings-change") == {
            "reason": "buildings-change",
            "source": "back-end",
        }

    def test_source_can_be_overridden(self):
        assert build_refresh_notification(
            "station-change", source="back-end-2"
        )["source"] == "back-end-2"

    def test_unknown_reason_is_rejected(self):
        # `reason` becomes a metric label on the Processing side, so an unknown
        # value must not leak through as a new series.
        with pytest.raises(ValueError):
            build_refresh_notification("manual")

    def test_settings_change_is_a_distinct_reason(self):
        # An admin editing a raw setting must be distinguishable from one saving
        # the dashboard config form, even though both write settings.
        assert build_refresh_notification("settings-change") == {
            "reason": "settings-change",
            "source": "back-end",
        }
        assert build_refresh_notification(
            "settings-change"
        ) != build_refresh_notification("config-change")
