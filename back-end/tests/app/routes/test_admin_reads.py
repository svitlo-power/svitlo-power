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
    ProcessingIdentityExchangeError,
    ProcessingIdentityUnavailableError,
    ProcessingNotConfiguredError,
    ProcessingResponseError,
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
    FeatureFlag.BUILDING_SUMMARIES_VIA_PROCESSING,
    FeatureFlag.STATIONS_DATA_VIA_PROCESSING,
    FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING,
    FeatureFlag.LOOKUPS_VIA_PROCESSING,
    FeatureFlag.PUSH_DEVICES_VIA_PROCESSING,
    FeatureFlag.LOGIN_HISTORY_VIA_PROCESSING,
    FeatureFlag.VISIT_STATS_VIA_PROCESSING,
    FeatureFlag.AUTH_PROFILE_VIA_PROCESSING,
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

    def test_response_error_forwards_the_upstream_detail(self):
        # The proxied detail must be the upstream message itself (the legacy
        # string), not the prefixed exception text.
        async def run():
            stub = _client_stub()
            stub.get = AsyncMock(
                side_effect=ProcessingResponseError(
                    "Processing returned 404: Unable to fetch YASNO regions",
                    404,
                    "Unable to fetch YASNO regions",
                )
            )
            with patch.object(admin_reads, "build_client", return_value=stub):
                with pytest.raises(Exception) as exc:
                    await call_processing(
                        _settings(), "yasno.regions", lambda c: c.get("/internal/v1/outage-schedules/regions")
                    )
            assert exc.value.status_code == 404
            assert exc.value.detail == "Unable to fetch YASNO regions"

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

    def test_identity_exchange_outage_is_503(self):
        async def run():
            stub = _client_stub()
            stub.get = AsyncMock(
                side_effect=ProcessingIdentityUnavailableError("offline")
            )
            with patch.object(admin_reads, "build_client", return_value=stub):
                with pytest.raises(Exception) as exc:
                    await call_processing(
                        _settings(), "bots.list", lambda c: c.get("/internal/v1/bots")
                    )
            assert exc.value.status_code == 503

        import asyncio

        asyncio.run(run())

    def test_invalid_subject_token_is_401(self):
        async def run():
            stub = _client_stub()
            stub.get = AsyncMock(
                side_effect=ProcessingIdentityExchangeError(
                    400, "subject token is invalid", "invalid_grant"
                )
            )
            with patch.object(admin_reads, "build_client", return_value=stub):
                with pytest.raises(Exception) as exc:
                    await call_processing(
                        _settings(), "bots.list", lambda c: c.get("/internal/v1/bots")
                    )
            assert exc.value.status_code == 401
            assert exc.value.detail == "subject token is invalid"

        import asyncio

        asyncio.run(run())

    def test_invalid_bff_client_is_upstream_error(self):
        async def run():
            stub = _client_stub()
            stub.get = AsyncMock(
                side_effect=ProcessingIdentityExchangeError(
                    401, "client authentication failed", "invalid_client"
                )
            )
            with patch.object(admin_reads, "build_client", return_value=stub):
                with pytest.raises(Exception) as exc:
                    await call_processing(
                        _settings(), "bots.list", lambda c: c.get("/internal/v1/bots")
                    )
            assert exc.value.status_code == 502
            assert exc.value.detail == "Identity rejected the token exchange"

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


def _app_with(register_fn, service, service_name="Settings"):
    app = FastAPI()
    register_fn(app)
    injector = MagicMock()
    injector.get = MagicMock(
        side_effect=lambda cls: _settings()
        if cls.__name__ == "Settings"
        else service
    )
    app.state.injector = injector
    from app.utils.jwt_dependencies import jwt_required

    app.dependency_overrides[jwt_required] = lambda: {"sub": "admin"}
    return app


class TestBuildingSummariesProxy:
    def test_flag_off_uses_the_legacy_service(self):
        feature_flags.set_enabled(FeatureFlag.BUILDING_SUMMARIES_VIA_PROCESSING, False)
        from app.routes.dashboard import register

        dashboard = MagicMock()
        dashboard.get_buildings_summary = AsyncMock(return_value=[])
        dashboard.get_buildings_with_summary = AsyncMock(return_value=[])
        app = _app_with(register, dashboard)
        client = TestClient(app)
        assert client.post("/api/dashboard/buildings/summary", json={"buildingIds": []}).status_code == 200
        assert client.get("/api/buildings/buildings").status_code == 200
        dashboard.get_buildings_summary.assert_awaited_once()
        dashboard.get_buildings_with_summary.assert_awaited_once()

    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.BUILDING_SUMMARIES_VIA_PROCESSING, True)
        from app.routes.dashboard import register

        dashboard = MagicMock()
        dashboard.get_buildings_summary = AsyncMock(return_value=[])
        dashboard.get_buildings_with_summary = AsyncMock(return_value=[])
        app = _app_with(register, dashboard)
        summary = [{"id": "507f1f77bcf86cd799439011", "chargeSource": "None"}]
        with patch(
            "app.routes.dashboard.call_processing",
            new=AsyncMock(return_value=summary),
        ) as forwarded:
            response = TestClient(app).post(
                "/api/dashboard/buildings/summary", json={"buildingIds": []}
            )
        assert response.status_code == 200
        forwarded.assert_awaited_once()
        dashboard.get_buildings_summary.assert_not_awaited()


class TestStationsDataProxy:
    def test_flag_off_uses_the_legacy_service(self):
        feature_flags.set_enabled(FeatureFlag.STATIONS_DATA_VIA_PROCESSING, False)
        from app.routes.stations_data import register

        stations = MagicMock()
        stations.get_stations_data = AsyncMock(return_value=[])
        app = _app_with(register, stations)
        response = TestClient(app).post(
            "/api/stationsData/stationsData", json={"lastSeconds": 60}
        )
        assert response.status_code == 200
        stations.get_stations_data.assert_awaited_once()

    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.STATIONS_DATA_VIA_PROCESSING, True)
        from app.routes.stations_data import register

        stations = MagicMock()
        stations.get_stations_data = AsyncMock(return_value=[])
        app = _app_with(register, stations)
        payload = [{"id": "1", "name": "S1", "data": []}]
        with patch(
            "app.routes.stations_data.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(app).post(
                "/api/stationsData/stationsData", json={"lastSeconds": 60}
            )
        assert response.status_code == 200
        assert response.json() == payload
        forwarded.assert_awaited_once()
        stations.get_stations_data.assert_not_awaited()


class TestStationConnectionsProxy:
    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING, True)
        from app.routes.station_connections import register

        connections = MagicMock()
        connections.get_connections = AsyncMock(return_value=[])
        app = _app_with(register, connections)
        payload = [
            {
                "id": "507f1f77bcf86cd799439011",
                "name": "Deye",
                "baseUrl": "https://eu.deyecloud.com",
                "appId": "app-1",
                "email": "a@b.c",
                "syncStationsOnPoll": True,
            }
        ]
        with patch(
            "app.routes.station_connections.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(app).get("/api/station-connections")
        assert response.status_code == 200
        forwarded.assert_awaited_once()
        connections.get_connections.assert_not_called()


class TestLookupsProxy:
    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.LOOKUPS_VIA_PROCESSING, True)
        from app.routes.lookup import register

        lookups = MagicMock()
        lookups.get_lookup_values = AsyncMock(return_value=[])
        app = _app_with(register, lookups)
        payload = [{"value": "507f1f77bcf86cd799439011", "text": "Home"}]
        with patch(
            "app.routes.lookup.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(app).get("/api/lookup/building")
        assert response.status_code == 200
        assert response.json() == payload
        forwarded.assert_awaited_once()
        lookups.get_lookup_values.assert_not_awaited()


class TestPushDevicesProxy:
    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING, True)
        from app.routes.push import register

        push = MagicMock()
        push.get_all_devices = AsyncMock(return_value=[])
        app = _app_with(register, push)
        payload = [
            {
                "id": "507f1f77bcf86cd799439011",
                "platform": "android",
                "language": "uk",
                "enabled": True,
                "disabledTopics": [],
                "buildings": [],
                "appVersion": "1.0",
                "createdAt": "2026-01-01T00:00:00Z",
                "lastSeen": "2026-01-02T00:00:00Z",
            }
        ]
        with patch(
            "app.routes.push.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(app).get("/api/push/devices")
        assert response.status_code == 200
        forwarded.assert_awaited_once()
        push.get_all_devices.assert_not_awaited()


class TestLoginHistoryProxy:
    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.LOGIN_HISTORY_VIA_PROCESSING, True)
        from app.routes.users import register

        users = MagicMock()
        users.get_login_history = AsyncMock(return_value=[])
        app = _app_with(register, users)
        payload = [
            {
                "id": "507f1f77bcf86cd799439012",
                "loginTime": "2026-01-01T00:00:00Z",
                "ipAddress": "127.0.0.1",
            }
        ]
        with patch(
            "app.routes.users.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(app).get(
                "/api/users/login-history/507f1f77bcf86cd799439011"
            )
        assert response.status_code == 200
        forwarded.assert_awaited_once()
        users.get_login_history.assert_not_awaited()


class TestVisitStatsProxy:
    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.VISIT_STATS_VIA_PROCESSING, True)
        from app.routes.visit_counter import register

        counter = MagicMock()
        counter.get_today_stats = AsyncMock(return_value={})
        app = _app_with(register, counter)
        payload = {"totalVisitors": 42, "dailyVisitors": 3}
        with patch(
            "app.routes.visit_counter.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(app).get("/api/visit/stats")
        assert response.status_code == 200
        assert response.json() == payload
        forwarded.assert_awaited_once()
        counter.get_today_stats.assert_not_awaited()


class TestPublicTopicsProxy:
    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.PUSH_TOPICS_VIA_PROCESSING, True)
        from app.routes.push import register

        push = MagicMock()
        push.get_enabled_topics = AsyncMock(return_value=[])
        app = _app_with(register, push)
        payload = [
            {
                "key": "outages",
                "name": {"en": "Outages"},
                "description": {"en": "Outage alerts"},
            }
        ]
        with patch(
            "app.routes.push.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(app).get("/api/push/topics")
        assert response.status_code == 200
        assert response.json() == payload
        forwarded.assert_awaited_once()
        push.get_enabled_topics.assert_not_awaited()

    def test_flag_off_uses_the_legacy_service(self):
        feature_flags.set_enabled(FeatureFlag.PUSH_TOPICS_VIA_PROCESSING, False)
        from app.routes.push import register

        push = MagicMock()
        push.get_enabled_topics = AsyncMock(return_value=[])
        app = _app_with(register, push)
        response = TestClient(app).get("/api/push/topics")
        assert response.status_code == 200
        push.get_enabled_topics.assert_awaited_once()


class TestAfterMutationBroadcastGating:
    def _fake_injector(self):
        events = MagicMock()
        events.broadcast_public = AsyncMock()
        events.broadcast_private = AsyncMock()
        injector = MagicMock()
        injector.get = MagicMock(return_value=events)
        return injector, events

    @pytest.mark.asyncio
    async def test_public_event_gated_without_producer(self):
        from app.routes.admin_reads import after_mutation

        injector, events = self._fake_injector()
        feature_flags.set_enabled(FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH, False)
        feature_flags.set_enabled(FeatureFlag.PROCESSING_PUBLISH_ENABLED, False)
        with patch("app.state.get_injector", return_value=injector):
            await after_mutation(MagicMock(), public_event="buildings_updated")

        events.broadcast_public.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_unconditional_public_broadcasts_without_producer(self):
        from app.routes.admin_reads import after_mutation

        injector, events = self._fake_injector()
        feature_flags.set_enabled(FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH, False)
        feature_flags.set_enabled(FeatureFlag.PROCESSING_PUBLISH_ENABLED, False)
        with patch("app.state.get_injector", return_value=injector):
            await after_mutation(
                MagicMock(),
                public_event="ext_data_updated",
                unconditional_public=True,
            )

        events.broadcast_public.assert_awaited_once_with("ext_data_updated")

    @pytest.mark.asyncio
    async def test_side_effect_failure_logs_error_with_event_names(self, caplog):
        import logging

        from app.routes.admin_reads import after_mutation

        injector, events = self._fake_injector()
        events.broadcast_private = AsyncMock(side_effect=RuntimeError("boom"))
        feature_flags.set_enabled(FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH, False)
        feature_flags.set_enabled(FeatureFlag.PROCESSING_PUBLISH_ENABLED, False)
        with patch("app.state.get_injector", return_value=injector), \
             caplog.at_level(logging.ERROR, logger="app.routes.admin_reads"):
            # Swallowed by design: the write already landed.
            await after_mutation(
                MagicMock(),
                private_event="ext_device_updated",
                refresh_reason="station-change",
            )

        assert "ext_device_updated" in caplog.text
        assert "station-change" in caplog.text
        assert "boom" in caplog.text


class TestGetChannelProxy:
    def _app(self, telegram):
        from app.routes.messages import register

        app = FastAPI()
        register(app)
        injector = MagicMock()
        injector.get = MagicMock(
            side_effect=lambda cls: _settings()
            if cls.__name__ == "Settings"
            else telegram
        )
        app.state.injector = injector
        from app.utils.jwt_dependencies import jwt_required

        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin"}
        return app

    def test_flag_off_uses_the_legacy_service(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, False)
        telegram = MagicMock()
        telegram.get_chat_info = MagicMock(side_effect=Exception("boom"))
        app = self._app(telegram)
        response = TestClient(app).post(
            "/api/messages/getChannel",
            json={"channelId": "-1001", "botId": "507f1f77bcf86cd799439011"},
        )
        assert response.status_code == 200
        assert response.json() == {
            "success": True,
            "channelName": "Invalid channel identifier",
        }

    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, True)
        telegram = MagicMock()
        app = self._app(telegram)
        with patch(
            "app.routes.messages.call_processing",
            new=AsyncMock(return_value={"channelName": "My Channel"}),
        ) as forwarded:
            response = TestClient(app).post(
                "/api/messages/getChannel",
                json={"channelId": "-1001", "botId": "507f1f77bcf86cd799439011"},
            )
        assert response.status_code == 200
        assert response.json() == {"success": True, "channelName": "My Channel"}
        forwarded.assert_awaited_once()
        telegram.get_chat_info.assert_not_called()

    def test_empty_channel_is_400_in_both_modes(self):
        telegram = MagicMock()
        app = self._app(telegram)
        for enabled in (False, True):
            feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, enabled)
            response = TestClient(app).post(
                "/api/messages/getChannel",
                json={"channelId": "", "botId": "507f1f77bcf86cd799439011"},
            )
            assert response.status_code == 400
            assert response.json() == {
                "detail": "channelId and botId should be specified"
            }


class TestAuthProfileProxy:
    def test_flag_on_forwards_to_the_processing(self):
        feature_flags.set_enabled(FeatureFlag.AUTH_PROFILE_VIA_PROCESSING, True)
        from app.routes.authorization import register

        authorization = MagicMock()
        authorization.get_user = AsyncMock(return_value=None)
        app = _app_with(register, authorization)
        payload = {"id": "507f1f77bcf86cd799439011", "name": "admin"}
        with patch(
            "app.routes.authorization.call_processing",
            new=AsyncMock(return_value=payload),
        ) as forwarded:
            response = TestClient(app).get("/api/auth/profile")
        assert response.status_code == 200
        assert response.json() == {
            "success": True,
            "userName": "admin",
            "userId": "507f1f77bcf86cd799439011",
        }
        forwarded.assert_awaited_once()
        authorization.get_user.assert_not_awaited()

    def test_flag_on_missing_user_is_400(self):
        feature_flags.set_enabled(FeatureFlag.AUTH_PROFILE_VIA_PROCESSING, True)
        from app.routes.authorization import register

        authorization = MagicMock()
        authorization.get_user = AsyncMock(return_value=None)
        app = _app_with(register, authorization)
        with patch(
            "app.routes.authorization.call_processing",
            new=AsyncMock(return_value=None),
        ):
            response = TestClient(app).get("/api/auth/profile")
        assert response.status_code == 400
