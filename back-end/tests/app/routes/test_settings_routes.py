from unittest.mock import AsyncMock, MagicMock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routes.settings import register
from app.utils.jwt_dependencies import jwt_required
from shared.models.system_setting import SystemSetting
from shared.services.settings.service import SettingsService


def make_read_only_setting():
    return SystemSetting(
        key="dashboard_outages_schedule_region",
        label="Schedule region",
        description="YASNO region ID",
        setting_type="number",
        default_value=0,
        value=25,
        editable=False,
        category_id="64a1a1a1a1a1a1a1a1a1a1a1",
    )


def make_test_client(settings_service, snapshot_service=None):
    app = FastAPI()
    register(app)
    mock_injector = MagicMock()
    # The injector hands back different services by type, so resolve on the
    # requested class rather than returning one object for everything.
    # `notify_settings_changed` resolves the snapshot service lazily; a plain
    # MagicMock there would hand back a non-awaitable.
    def resolve(service_type):
        if service_type is SettingsService:
            return settings_service
        return (
            snapshot_service
            if snapshot_service is not None
            else _make_snapshot_service()
        )

    mock_injector.get = MagicMock(side_effect=resolve)
    app.state.injector = mock_injector
    app.dependency_overrides[jwt_required] = lambda: {"sub": "test-user"}
    return TestClient(app)


def _make_snapshot_service():
    snapshot_service = MagicMock()
    snapshot_service.notify_data_changed = AsyncMock()
    return snapshot_service


def make_editable_setting():
    setting = make_read_only_setting()
    setting.editable = True
    return setting


def test_single_setting_update_rejects_read_only_flag():
    settings_service = MagicMock()
    settings_service.get_setting = AsyncMock(return_value=make_read_only_setting())
    settings_service.set_value = AsyncMock()

    response = make_test_client(settings_service).put(
        "/api/settings/dashboard_outages_schedule_region",
        json={"value": 26},
    )

    assert response.status_code == 409
    assert response.json()["detail"] == (
        "Setting 'dashboard_outages_schedule_region' is read-only"
    )
    settings_service.set_value.assert_not_awaited()


def test_bulk_setting_update_rejects_read_only_flag_before_updating():
    settings_service = MagicMock()
    settings_service.get_setting = AsyncMock(return_value=make_read_only_setting())
    settings_service.bulk_update = AsyncMock()

    response = make_test_client(settings_service).post(
        "/api/settings/bulk",
        json={"updates": {"dashboard_outages_schedule_region": 26}},
    )

    assert response.status_code == 409
    settings_service.bulk_update.assert_not_awaited()


def test_reset_to_defaults_endpoint_is_not_registered():
    response = make_test_client(MagicMock()).post("/api/settings/reset")

    assert response.status_code == 405


def test_single_setting_update_notifies_processing():
    settings_service = MagicMock()
    settings_service.get_setting = AsyncMock(return_value=make_editable_setting())
    settings_service.set_value = AsyncMock(return_value=make_editable_setting())
    snapshot_service = _make_snapshot_service()

    response = make_test_client(settings_service, snapshot_service).put(
        "/api/settings/estimate_discharge_period_minutes",
        json={"value": 60},
    )

    assert response.status_code == 200
    # `settings-change`, never `config-change`: the latter belongs to the
    # dashboard config form saved through `DashboardService.save_config`.
    snapshot_service.notify_data_changed.assert_awaited_once_with(
        "settings-change"
    )


def test_bulk_setting_update_notifies_processing_once():
    settings_service = MagicMock()
    settings_service.get_setting = AsyncMock(return_value=make_editable_setting())
    settings_service.bulk_update = AsyncMock(
        return_value={"estimate_discharge_period_minutes": True}
    )
    snapshot_service = _make_snapshot_service()

    response = make_test_client(settings_service, snapshot_service).post(
        "/api/settings/bulk",
        json={"updates": {"estimate_discharge_period_minutes": 60}},
    )

    assert response.status_code == 200
    # One hint for the batch: Processing re-reads every setting, so N
    # notifications would only coalesce into the same single build.
    snapshot_service.notify_data_changed.assert_awaited_once_with(
        "settings-change"
    )


def test_bulk_update_with_no_applied_change_does_not_notify():
    settings_service = MagicMock()
    settings_service.get_setting = AsyncMock(return_value=make_editable_setting())
    settings_service.bulk_update = AsyncMock(
        return_value={"estimate_discharge_period_minutes": False}
    )
    snapshot_service = _make_snapshot_service()

    response = make_test_client(settings_service, snapshot_service).post(
        "/api/settings/bulk",
        json={"updates": {"estimate_discharge_period_minutes": 60}},
    )

    assert response.status_code == 200
    snapshot_service.notify_data_changed.assert_not_awaited()


def test_read_only_rejection_does_not_notify():
    settings_service = MagicMock()
    settings_service.get_setting = AsyncMock(return_value=make_read_only_setting())
    settings_service.set_value = AsyncMock()
    snapshot_service = _make_snapshot_service()

    response = make_test_client(settings_service, snapshot_service).put(
        "/api/settings/dashboard_outages_schedule_region",
        json={"value": 26},
    )

    assert response.status_code == 409
    snapshot_service.notify_data_changed.assert_not_awaited()
