"""Tests for the Phase 5 snapshot health gate in app/routes/health.py."""
from unittest.mock import MagicMock

import pytest

from app.routes.health import _snapshot_producer_active
from shared.features import FeatureFlag, feature_flags
from shared.health import HealthStatus, health_registry


@pytest.fixture(autouse=True)
def reset_flags():
    previous = {
        flag: feature_flags.get_config(flag)
        for flag in (
            FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH,
            FeatureFlag.PROCESSING_PUBLISH_ENABLED,
        )
    }
    yield
    for flag, config in previous.items():
        feature_flags.set_enabled(flag, bool(config and config.enabled))


class TestSnapshotProducerActive:
    def test_true_while_the_legacy_producer_publishes(self):
        feature_flags.set_enabled(FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH, True)
        feature_flags.set_enabled(FeatureFlag.PROCESSING_PUBLISH_ENABLED, False)

        assert _snapshot_producer_active() is True

    def test_false_once_processing_owns_the_snapshot(self):
        # After the cutover the back-end only publishes hints, so its in-process
        # gauges stay at zero and must not be read as a failed publish.
        feature_flags.set_enabled(FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH, False)
        feature_flags.set_enabled(FeatureFlag.PROCESSING_PUBLISH_ENABLED, True)

        assert _snapshot_producer_active() is False


class TestDashboardSnapshotHealthCheck:
    async def test_reports_healthy_when_processing_owns_publishing(self):
        feature_flags.set_enabled(FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH, False)
        feature_flags.set_enabled(FeatureFlag.PROCESSING_PUBLISH_ENABLED, True)

        # The gauges are zero in this process, which used to read as
        # "No snapshot published yet" and made /health permanently unhealthy.
        from app.routes.health import register_health_checks

        register_health_checks(MagicMock(), MagicMock())
        try:
            result = (await health_registry.run_all())["checks"][
                "dashboard_snapshot"
            ]
        finally:
            health_registry._checks.pop("dashboard_snapshot", None)

        assert result["status"] == HealthStatus.HEALTHY.value
        assert result["details"]["producer"] == "processing"