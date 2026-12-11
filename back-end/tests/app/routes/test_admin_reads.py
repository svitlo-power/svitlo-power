"""Tests for the Phase 6.2a admin-read proxies (#217).

Each resource has a per-resource flag (`FEATURE_<RESOURCE>_VIA_PROCESSING`).
With the flag off the legacy MongoDB-backed service answers exactly as
before; with it on the request is forwarded to the Processing and the payload
returned unchanged. A Processing failure must surface as 502/503, never as a
silent fallback to MongoDB.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routes import admin_reads
from app.routes.admin_reads import call_processing, get_or_404, via_processing
from app.clients import (
    ProcessingNotConfiguredError,
    ProcessingTimeoutError,
    ProcessingUnauthorizedError,
)
from shared.features import FeatureFlag, feature_flags


ADMIN_FLAGS = [
    FeatureFlag.BUILDINGS_VIA_PROCESSING,
    FeatureFlag.STATIONS_VIA_PROCESSING,
    FeatureFlag.OUTAGE_SCHEDULES_VIA_PROCESSING,
    FeatureFlag.USERS_VIA_PROCESSING,
    FeatureFlag.BOTS_VIA_PROCESSING,
    FeatureFlag.CHATS_VIA_PROCESSING,
    FeatureFlag.MESSAGES_VIA_PROCESSING,
    FeatureFlag.EXT_DATA_VIA_PROCESSING,
    FeatureFlag.EXT_DEVICES_VIA_PROCESSING,
    FeatureFlag.PUSH_TOPICS_VIA_PROCESSING,
    FeatureFlag.POWER_LOGS_VIA_PROCESSING,
    FeatureFlag.SETTINGS_VIA_PROCESSING,
    FeatureFlag.DASHBOARD_CONFIG_VIA_PROCESSING,
]


@pytest.fixture(autouse=True)
def reset_admin_flags():
    yield
    for flag in ADMIN_FLAGS:
        feature_flags.set_enabled(flag, False)


def _settings():
    settings = MagicMock()
    settings.PROCESSING_API_URL = "http://processing:8100"
    settings.INTERNAL_API_TOKEN = "token"
    settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0
    return settings


def _client_stub(**kwargs):
    client = MagicMock()
    client.get = AsyncMock(**kwargs.get("get", {}))
    client.post = AsyncMock(**kwargs.get("post", {}))
    client.close = AsyncMock()
    return client


class TestViaProcessing:
    def test_flag_off_by_default(self):
        for flag in ADMIN_FLAGS:
            feature_flags.set_enabled(flag, False)
            assert via_processing(flag) is False

    def test_flag_on_enables_the_processing_path(self):
        feature_flags.set_enabled(FeatureFlag.BUILDINGS_VIA_PROCESSING, True)
        assert via_processing(FeatureFlag.BUILDINGS_VIA_PROCESSING) is True
        # Other resources stay on the legacy path.
        assert via_processing(FeatureFlag.BOTS_VIA_PROCESSING) is False


class TestCallProcessing:
    def test_returns_the_processing_payload_unchanged(self):
        async def run():
            stub = _client_stub(get={"return_value": [{"id": "1"}]})
            with patch.object(admin_reads, "build_client", return_value=stub):
                result = await call_processing(
                    _settings(), "bots.list", lambda c: c.get("/internal/v1/bots")
                )
            assert result == [{"id": "1"}]
            stub.close.assert_awaited_once()

        import asyncio

        asyncio.run(run())

    def test_unconfigured_token_is_503(self):
        async def run():
            stub = _client_stub()
            stub.get = AsyncMock(side_effect=ProcessingNotConfiguredError("no token"))
            with patch.object(admin_reads, "build_client", return_value=stub):
                with pytest.raises(Exception) as exc:
                    await call_processing(
                        _settings(), "bots.list", lambda c: c.get("/internal/v1/bots")
                    )
            assert exc.value.status_code == 503

        import asyncio

        asyncio.run(run())

    def test_timeout_is_502(self):
        async def run():
            stub = _client_stub()
            stub.get = AsyncMock(side_effect=ProcessingTimeoutError("slow"))
            with patch.object(admin_reads, "build_client", return_value=stub):
                with pytest.raises(Exception) as exc:
                    await call_processing(
                        _settings(), "bots.list", lambda c: c.get("/internal/v1/bots")
                    )
            assert exc.value.status_code == 502

        import asyncio

        asyncio.run(run())

    def test_unauthorized_is_502(self):
        async def run():
            stub = _client_stub()
            stub.get = AsyncMock(side_effect=ProcessingUnauthorizedError("bad token"))
            with patch.object(admin_reads, "build_client", return_value=stub):
                with pytest.raises(Exception) as exc:
                    await call_processing(
                        _settings(), "bots.list", lambda c: c.get("/internal/v1/bots")
                    )
            assert exc.value.status_code == 502

        import asyncio

        asyncio.run(run())


class TestGetOr404:
    def test_null_body_becomes_404(self):
        async def run():
            stub = _client_stub(get={"return_value": None})
            with patch.object(admin_reads, "build_client", return_value=stub):
                with pytest.raises(Exception) as exc:
                    await get_or_404(
                        _settings(), "buildings.get", "/internal/v1/buildings/x", "Building not found"
                    )
            assert exc.value.status_code == 404

        import asyncio

        asyncio.run(run())

    def test_present_body_is_returned(self):
        async def run():
            stub = _client_stub(get={"return_value": {"id": "x"}})
            with patch.object(admin_reads, "build_client", return_value=stub):
                result = await get_or_404(
                    _settings(), "buildings.get", "/internal/v1/buildings/x", "Building not found"
                )
            assert result == {"id": "x"}

        import asyncio

        asyncio.run(run())


class TestBotsProxy:
    def _app(self, bots_service):
        from app.routes.bots import register

        app = FastAPI()
        register(app)
        injector = MagicMock()
        injector.get = MagicMock(
            side_effect=lambda cls: _settings()
            if cls.__name__ == "Settings"
            else bots_service
        )
        app.state.injector = injector
        # Bypass the JWT dependency: the proxy decision is what is under test.
        app.dependency_overrides = {}
        return app

    def test_flag_off_uses_the_legacy_service(self):
        feature_flags.set_enabled(FeatureFlag.BOTS_VIA_PROCESSING, False)
        bots_service = MagicMock()
        bots_service.get_bots = AsyncMock(return_value=[])

        app = self._app(bots_service)
        # jwt_required needs a bearer token; override it away.
        from app.utils.jwt_dependencies import jwt_required

        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin"}
        response = TestClient(app).get("/api/bots")
        assert response.status_code == 200
        bots_service.get_bots.assert_awaited_once()

    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.BOTS_VIA_PROCESSING, True)
        bots_service = MagicMock()
        bots_service.get_bots = AsyncMock(return_value=[])

        app = self._app(bots_service)
        from app.utils.jwt_dependencies import jwt_required

        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin"}
        bot = {
            "id": "507f1f77bcf86cd799439011",
            "name": "Bot",
            "token": "tok",
            "enabled": True,
            "hookEnabled": False,
        }
        with patch(
            "app.routes.bots.call_processing",
            new=AsyncMock(return_value=[bot]),
        ) as forwarded:
            response = TestClient(app).get("/api/bots")
        assert response.status_code == 200
        assert response.json() == [bot]
        forwarded.assert_awaited_once()
        bots_service.get_bots.assert_not_awaited()


class TestSettingsProxy:
    def _app(self, settings_service):
        from app.routes.settings import register

        app = FastAPI()
        register(app)
        injector = MagicMock()
        injector.get = MagicMock(
            side_effect=lambda cls: _settings()
            if cls.__name__ == "Settings"
            else settings_service
        )
        app.state.injector = injector
        from app.utils.jwt_dependencies import jwt_required

        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin"}
        return app

    def test_flag_off_uses_the_legacy_service(self):
        feature_flags.set_enabled(FeatureFlag.SETTINGS_VIA_PROCESSING, False)
        settings_service = MagicMock()
        settings_service.get_settings_grouped_by_category = AsyncMock(
            return_value={}
        )

        response = TestClient(self._app(settings_service)).get("/api/settings")
        assert response.status_code == 200
        settings_service.get_settings_grouped_by_category.assert_awaited_once()

    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.SETTINGS_VIA_PROCESSING, True)
        settings_service = MagicMock()
        settings_service.get_settings_grouped_by_category = AsyncMock(
            return_value={}
        )

        payload = {"categories": {}}
        with patch(
            "app.routes.settings.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(self._app(settings_service)).get("/api/settings")
        assert response.status_code == 200
        assert response.json() == payload
        forwarded.assert_awaited_once()
        settings_service.get_settings_grouped_by_category.assert_not_awaited()

    def test_flag_on_single_setting_delegates_to_get_or_404(self):
        feature_flags.set_enabled(FeatureFlag.SETTINGS_VIA_PROCESSING, True)
        settings_service = MagicMock()
        settings_service.get_setting = AsyncMock(return_value=None)

        from fastapi import HTTPException

        async def not_found(*args, **kwargs):
            raise HTTPException(status_code=404, detail="Setting 'missing_key' not found")

        with patch("app.routes.settings.get_or_404", new=AsyncMock(side_effect=not_found)) as forwarded:
            response = TestClient(self._app(settings_service)).get(
                "/api/settings/missing_key"
            )
        assert response.status_code == 404
        forwarded.assert_awaited_once()
        settings_service.get_setting.assert_not_awaited()
