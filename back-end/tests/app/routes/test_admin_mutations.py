"""Tests for the Phase 6.2b admin-mutation proxies (#218).

Each mutation route checks its per-resource flag. With the flag off the
legacy MongoDB-backed service answers exactly as before; with it on the
request is forwarded to the Processing (actor + request id attached for the
audit row) and the back-end runs its snapshot/SSE side-effects afterwards.
A Processing failure must surface as 502/503, never as a silent fallback.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routes import admin_reads
from app.routes.admin_reads import actor_sub, request_id
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag, feature_flags


@pytest.fixture(autouse=True)
def reset_flags():
    yield
    for flag in FeatureFlag:
        if flag.value.endswith("_via_processing"):
            feature_flags.set_enabled(flag, False)


def _settings():
    settings = MagicMock()
    settings.PROCESSING_API_URL = "http://processing:8100"
    settings.INTERNAL_API_TOKEN = "token"
    settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0
    return settings


def _injector(app, **services):
    injector = MagicMock()
    injector.get = MagicMock(
        side_effect=lambda cls: services.get(cls.__name__, MagicMock())
    )
    app.state.injector = injector
    return injector


def _client_stub(**kwargs):
    client = MagicMock()
    client.get = AsyncMock(**kwargs.get("get", {}))
    client.post = AsyncMock(**kwargs.get("post", {}))
    client.patch = AsyncMock(**kwargs.get("patch", {}))
    client.put = AsyncMock(**kwargs.get("put", {}))
    client.delete = AsyncMock(**kwargs.get("delete", {}))
    client.close = AsyncMock()
    return client


class TestActorForwarding:
    def test_actor_sub_reads_the_jwt_sub(self):
        assert actor_sub({"sub": "admin@example.com"}) == "admin@example.com"
        assert actor_sub({}) is None
        assert actor_sub(None) is None

    def test_actor_sub_rejects_non_dict_claims_and_non_string_sub(self):
        # jwt_required always returns a dict; anything else is a caller bug
        # and must record no actor rather than a stringified object.
        assert actor_sub("admin@example.com") is None
        assert actor_sub({"sub": 42}) is None
        assert actor_sub({"sub": ""}) is None

    def test_request_id_prefers_the_inbound_header(self):
        request = MagicMock()
        request.headers.get = MagicMock(return_value="req-9")
        assert request_id(request) == "req-9"

    def test_request_id_falls_back_to_a_uuid(self):
        request = MagicMock()
        request.headers.get = MagicMock(return_value=None)
        value = request_id(request)
        assert len(value) == 36 and value.count("-") == 4


class TestBuildingMutations:
    BUILDING_ID = "507f1f77bcf86cd799439011"
    PAYLOAD = {
        "name": {"en": "Home"},
        "color": "#fff",
        "enabled": True,
        "order": 1,
        "stationId": None,
        "reportUserIds": [],
    }

    def _app(self):
        from app.routes.dashboard import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_create_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.BUILDINGS_VIA_PROCESSING, True)
        app = self._app()
        dashboard = MagicMock()
        dashboard.create_building = AsyncMock()
        _injector(app, DashboardService=dashboard, Settings=_settings())
        stub = _client_stub(post={"return_value": {"success": True, "id": self.BUILDING_ID}})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.dashboard.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).post("/api/dashboard/buildings", json=self.PAYLOAD)

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.BUILDING_ID}
        stub.post.assert_awaited_once()
        # The read-only response fields must be stripped before forwarding:
        # the Processing DTO rejects unknown keys (forbidNonWhitelisted).
        forwarded = stub.post.await_args.args[1]
        assert "id" not in forwarded
        assert "hasBoundStation" not in forwarded
        dashboard.create_building.assert_not_awaited()
        after.assert_awaited_once()

    def test_create_uses_legacy_when_flag_off(self):
        app = self._app()
        dashboard = MagicMock()
        dashboard.create_building = AsyncMock(return_value=self.BUILDING_ID)
        _injector(app, DashboardService=dashboard, Settings=_settings())

        response = TestClient(app).post("/api/dashboard/buildings", json=self.PAYLOAD)

        assert response.status_code == 200
        dashboard.create_building.assert_awaited_once()

    def test_update_proxies_patch(self):
        feature_flags.set_enabled(FeatureFlag.BUILDINGS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, DashboardService=MagicMock(), Settings=_settings())
        stub = _client_stub(patch={"return_value": {"success": True, "id": self.BUILDING_ID}})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.dashboard.after_mutation", new=AsyncMock()):
            response = TestClient(app).put(
                f"/api/dashboard/buildings/{self.BUILDING_ID}", json=self.PAYLOAD
            )

        assert response.status_code == 200
        path, forwarded = stub.patch.await_args.args
        assert path == f"/internal/v1/buildings/{self.BUILDING_ID}"
        assert "id" not in forwarded
        assert "hasBoundStation" not in forwarded

    def test_delete_proxies_and_returns_envelope(self):
        feature_flags.set_enabled(FeatureFlag.BUILDINGS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, DashboardService=MagicMock(), Settings=_settings())
        stub = _client_stub(delete={"return_value": {"success": True, "id": self.BUILDING_ID}})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.dashboard.after_mutation", new=AsyncMock()):
            response = TestClient(app).delete(
                f"/api/dashboard/buildings/{self.BUILDING_ID}"
            )

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.BUILDING_ID}


class TestStationMutations:
    STATION_ID = "507f1f77bcf86cd799439011"
    PAYLOAD = {
        "id": STATION_ID,
        "enabled": True,
        "order": 2,
        "batteryCapacity": 12.5,
        "alias": {"en": "Home"},
        "dischargeTargetSoc": 15,
        "chargeTargetSoc": 90,
    }

    def _app(self):
        from app.routes.stations import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_save_proxies_patch_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.STATIONS_VIA_PROCESSING, True)
        app = self._app()
        stations = MagicMock()
        stations.edit_station = AsyncMock()
        _injector(
            app,
            StationsService=stations,
            StationConnectionsService=MagicMock(),
            Settings=_settings(),
        )
        stub = _client_stub(
            patch={"return_value": {"success": True, "id": self.STATION_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.stations.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).put("/api/stations/save", json=self.PAYLOAD)

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.STATION_ID}
        path, payload = stub.patch.await_args.args
        assert path == f"/internal/v1/stations/{self.STATION_ID}"
        assert payload["batteryCapacity"] == 12.5
        stations.edit_station.assert_not_awaited()
        after.assert_awaited_once()

    def test_save_without_id_answers_404_without_calling_processing(self):
        feature_flags.set_enabled(FeatureFlag.STATIONS_VIA_PROCESSING, True)
        app = self._app()
        stations = MagicMock()
        stations.edit_station = AsyncMock()
        _injector(
            app,
            StationsService=stations,
            StationConnectionsService=MagicMock(),
            Settings=_settings(),
        )
        stub = _client_stub()

        payload = {k: v for k, v in self.PAYLOAD.items() if k != "id"}
        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).put("/api/stations/save", json=payload)

        assert response.status_code == 404
        stub.patch.assert_not_awaited()

    def test_save_uses_legacy_when_flag_off(self):
        app = self._app()
        stations = MagicMock()
        stations.edit_station = AsyncMock()
        _injector(
            app,
            StationsService=stations,
            StationConnectionsService=MagicMock(),
            Settings=_settings(),
        )

        response = TestClient(app).put("/api/stations/save", json=self.PAYLOAD)

        assert response.status_code == 200
        stations.edit_station.assert_awaited_once()


class TestSettingMutations:
    def _app(self):
        from app.routes.settings import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_update_proxies_put_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.SETTINGS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.set_value = AsyncMock()
        _injector(app, SettingsService=service, Settings=_settings())
        stub = _client_stub(
            put={
                "return_value": {
                    "key": "some_key",
                    "label": {"en": "Some"},
                    "description": {"en": "Some setting"},
                    "setting_type": "number",
                    "default_value": 1,
                    "value": 42,
                    "validation": None,
                    "editable": True,
                    "category_id": "507f1f77bcf86cd799439011",
                    "created_at": "2026-01-01T00:00:00",
                    "updated_at": "2026-01-01T00:00:00",
                }
            }
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.settings.notify_settings_changed", new=AsyncMock()) as notify:
            response = TestClient(app).put(
                "/api/settings/some_key", json={"value": 42}
            )

        assert response.status_code == 200
        assert response.json()["value"] == 42
        path, payload = stub.put.await_args.args
        assert path == "/internal/v1/settings/some_key"
        assert payload == {"value": 42}
        service.set_value.assert_not_awaited()
        notify.assert_awaited_once()

    def test_bulk_proxies_post_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.SETTINGS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.bulk_update = AsyncMock()
        _injector(app, SettingsService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"a": True, "b": False}})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.settings.notify_settings_changed", new=AsyncMock()):
            response = TestClient(app).post(
                "/api/settings/bulk", json={"updates": {"a": 1, "b": 2}}
            )

        assert response.status_code == 200
        assert response.json() == {"a": True, "b": False}
        service.bulk_update.assert_not_awaited()

    def test_update_uses_legacy_when_flag_off(self):
        app = self._app()
        from app.models.api import SettingResponse
        from shared.models.localizable_value import LocalizableValue
        from shared.models.system_setting import SystemSetting

        setting = SystemSetting(
            key="some_key",
            label=LocalizableValue({"en": "Some"}),
            description=LocalizableValue({"en": "Some setting"}),
            setting_type="number",
            default_value=1,
            value=1,
            category_id="507f1f77bcf86cd799439011",
        )
        service = MagicMock()
        service.get_setting = AsyncMock(return_value=setting)
        service.set_value = AsyncMock(return_value=setting)
        _injector(app, SettingsService=service, Settings=_settings())

        with patch("app.routes.settings.notify_settings_changed", new=AsyncMock()):
            response = TestClient(app).put(
                "/api/settings/some_key", json={"value": 42}
            )

        assert response.status_code == 200
        service.set_value.assert_awaited_once()


class TestDashboardConfigMutations:
    PAYLOAD = {
        "title": {"en": "New title"},
        "outagesSchedule": {
            "enable": True,
            "regionId": 25,
            "dsoId": 902,
            "queue": "1.1",
        },
    }

    def _app(self):
        from app.routes.dashboard import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_update_proxies_put_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.DASHBOARD_CONFIG_VIA_PROCESSING, True)
        app = self._app()
        dashboard = MagicMock()
        dashboard.save_config = AsyncMock()
        _injector(app, DashboardService=dashboard, Settings=_settings())
        stub = _client_stub(
            put={
                "return_value": {
                    "title": {"en": "New title"},
                    "outagesSchedule": {
                        "enable": True,
                        "regionId": 25,
                        "dsoId": 902,
                        "queue": "1.1",
                    },
                }
            }
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.dashboard.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).put("/api/dashboard/config", json=self.PAYLOAD)

        assert response.status_code == 200
        assert response.json()["title"] == {"en": "New title"}
        path, payload = stub.put.await_args.args
        assert path == "/internal/v1/dashboard-config"
        assert payload["outagesSchedule"]["queue"] == "1.1"
        dashboard.save_config.assert_not_awaited()
        after.assert_awaited_once()

    def test_update_uses_legacy_when_flag_off(self):
        app = self._app()
        from shared.models.api.dashboard import DashboardConfigResponse
        from shared.models.localizable_value import LocalizableValue

        config = DashboardConfigResponse(
            title=LocalizableValue({"en": "Legacy"}),
        )
        dashboard = MagicMock()
        dashboard.save_config = AsyncMock(return_value=config)
        _injector(app, DashboardService=dashboard, Settings=_settings())

        response = TestClient(app).put("/api/dashboard/config", json=self.PAYLOAD)

        assert response.status_code == 200
        dashboard.save_config.assert_awaited_once()


class TestBotMutations:
    BOT_ID = "507f1f77bcf86cd799439011"

    def _app(self):
        from app.routes.bots import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_create_proxies_post_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.BOTS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.create_bot = AsyncMock()
        _injector(app, BotsService=service, Settings=_settings())
        stub = _client_stub(
            post={"return_value": {"success": True, "id": self.BOT_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post(
                "/api/bots",
                json={"token": "t", "enabled": True, "hookEnabled": True},
            )

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.BOT_ID}
        service.create_bot.assert_not_awaited()

    def test_update_proxies_put_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.BOTS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, BotsService=MagicMock(), Settings=_settings())
        stub = _client_stub(
            put={"return_value": {"success": True, "id": self.BOT_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).put(
                f"/api/bots/{self.BOT_ID}",
                json={"enabled": True, "hookEnabled": False},
            )

        assert response.status_code == 200
        path, _payload = stub.put.await_args.args
        assert path == f"/internal/v1/bots/{self.BOT_ID}"

    def test_delete_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.BOTS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, BotsService=MagicMock(), Settings=_settings())
        stub = _client_stub(
            delete={"return_value": {"success": True, "id": self.BOT_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).delete(f"/api/bots/{self.BOT_ID}")

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.BOT_ID}

    def test_delete_is_404_when_flag_off(self):
        # No legacy delete route existed; flag off means no delete path.
        app = self._app()
        _injector(app, BotsService=MagicMock(), Settings=_settings())

        response = TestClient(app).delete(f"/api/bots/{self.BOT_ID}")

        assert response.status_code == 404


class TestUserMutations:
    USER_ID = "507f1f77bcf86cd799439011"

    def _app(self):
        from app.routes.users import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_save_without_id_creates_via_processing(self):
        feature_flags.set_enabled(FeatureFlag.USERS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.save_user = AsyncMock()
        _injector(app, UsersService=service, Settings=_settings())
        stub = _client_stub(
            post={"return_value": {"id": self.USER_ID, "resetToken": "reset-1"}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).put(
                "/api/users/save",
                json={"name": "alice", "isActive": True, "isReporter": False},
            )

        assert response.status_code == 200
        assert response.json() == {
            "success": True,
            "id": self.USER_ID,
            "resetToken": "reset-1",
        }
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/users"
        # Full forwarded shape, including the proxy-synthesized default.
        assert payload == {
            "name": "alice",
            "isActive": True,
            "isReporter": False,
            "reportMode": "event",
        }
        service.save_user.assert_not_awaited()

    def test_save_with_id_updates_via_processing(self):
        feature_flags.set_enabled(FeatureFlag.USERS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, UsersService=MagicMock(), Settings=_settings())
        stub = _client_stub(
            put={"return_value": {"success": True, "id": self.USER_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).put(
                "/api/users/save",
                json={
                    "id": self.USER_ID,
                    "name": "alice",
                    "isActive": True,
                    "isReporter": True,
                    "reportMode": "event",
                },
            )

        assert response.status_code == 200
        assert response.json() == {
            "success": True,
            "id": self.USER_ID,
            "resetToken": None,
        }
        path, payload = stub.put.await_args.args
        assert path == f"/internal/v1/users/{self.USER_ID}"
        assert payload == {
            "name": "alice",
            "isActive": True,
            "isReporter": True,
            "reportMode": "event",
        }

    def test_delete_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.USERS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, UsersService=MagicMock(), Settings=_settings())
        stub = _client_stub(
            delete={"return_value": {"success": True, "id": self.USER_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).delete(f"/api/users/delete/{self.USER_ID}")

        assert response.status_code == 200
        assert response.json() == {"success": True}

    def test_generate_token_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.USERS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, UsersService=MagicMock(), Settings=_settings())
        stub = _client_stub(post={"return_value": {"token": "tok-1"}})

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post(
                f"/api/users/generate-token/{self.USER_ID}"
            )

        assert response.status_code == 200
        assert response.json() == {"success": True, "token": "tok-1"}
        path, _payload = stub.post.await_args.args
        assert path == f"/internal/v1/users/{self.USER_ID}/reporter-token"

    def test_delete_token_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.USERS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, UsersService=MagicMock(), Settings=_settings())
        stub = _client_stub(
            delete={"return_value": {"success": True, "id": self.USER_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).delete(
                f"/api/users/delete-token/{self.USER_ID}"
            )

        assert response.status_code == 200
        assert response.json() == {"success": True}

    def test_save_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        service.save_user = AsyncMock(return_value=(self.USER_ID, "reset-legacy"))
        _injector(app, UsersService=service, Settings=_settings())

        response = TestClient(app).put(
            "/api/users/save",
            json={"name": "alice", "isActive": True, "isReporter": False},
        )

        assert response.status_code == 200
        assert response.json()["resetToken"] == "reset-legacy"
        service.save_user.assert_awaited_once()


class TestChatMutations:
    CHAT_ID = "507f1f77bcf86cd799439011"

    def _app(self):
        from app.routes.chats import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_approve_proxies_state_patch(self):
        feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.approve_chat_request = AsyncMock()
        _injector(app, ChatsService=service, Settings=_settings())
        stub = _client_stub(
            patch={"return_value": {"success": True, "id": self.CHAT_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.chats.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).patch(
                "/api/chats/approve", json={"id": self.CHAT_ID}
            )

        assert response.status_code == 200
        assert response.json() == {"ok": True}
        path, payload = stub.patch.await_args.args
        assert path == f"/internal/v1/chat-requests/{self.CHAT_ID}"
        assert payload == {"state": "approved"}
        service.approve_chat_request.assert_not_awaited()
        after.assert_awaited_once()

    def test_reject_proxies_state_patch(self):
        feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, ChatsService=MagicMock(), Settings=_settings())
        stub = _client_stub(
            patch={"return_value": {"success": True, "id": self.CHAT_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.chats.after_mutation", new=AsyncMock()):
            response = TestClient(app).patch(
                "/api/chats/reject", json={"id": self.CHAT_ID}
            )

        assert response.status_code == 200
        _path, payload = stub.patch.await_args.args
        assert payload == {"state": "rejected"}

    def test_disallow_proxies_allowed_chat_delete(self):
        feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, True)
        app = self._app()
        _injector(app, ChatsService=MagicMock(), Settings=_settings())
        stub = _client_stub(
            delete={"return_value": {"success": True, "id": self.CHAT_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.chats.after_mutation", new=AsyncMock()):
            response = TestClient(app).patch(
                "/api/chats/disallow", json={"id": self.CHAT_ID}
            )

        assert response.status_code == 200
        path = stub.delete.await_args.args[0]
        assert path == f"/internal/v1/allowed-chats/{self.CHAT_ID}"

    def test_approve_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        service.approve_chat_request = AsyncMock()
        _injector(app, ChatsService=service, Settings=_settings())

        response = TestClient(app).patch(
            "/api/chats/approve", json={"id": self.CHAT_ID}
        )

        assert response.status_code == 200
        service.approve_chat_request.assert_awaited_once()


class TestMessageMutations:
    MESSAGE_ID = "507f1f77bcf86cd799439011"
    BOT_ID = "507f1f77bcf86cd799439012"
    PAYLOAD = {
        "name": "Morning",
        "channelId": "-100123",
        "stations": [],
        "botId": BOT_ID,
        "messageTemplate": "hi",
        "shouldSendTemplate": "true",
        "timeoutTemplate": "300",
        "enabled": True,
        "language": "en",
    }

    def _app(self):
        from app.routes.messages import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_create_proxies_post_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.create_message = AsyncMock()
        _injector(
            app,
            MessagesService=service,
            TelegramService=MagicMock(),
            Settings=_settings(),
        )
        stub = _client_stub(
            post={"return_value": {"success": True, "id": self.MESSAGE_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.messages.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).post("/api/messages", json=self.PAYLOAD)

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.MESSAGE_ID}
        service.create_message.assert_not_awaited()
        after.assert_awaited_once()

    def test_update_proxies_put_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, True)
        app = self._app()
        _injector(
            app,
            MessagesService=MagicMock(),
            TelegramService=MagicMock(),
            Settings=_settings(),
        )
        stub = _client_stub(
            put={"return_value": {"success": True, "id": self.MESSAGE_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.messages.after_mutation", new=AsyncMock()):
            response = TestClient(app).put(
                f"/api/messages/{self.MESSAGE_ID}", json=self.PAYLOAD
            )

        assert response.status_code == 200
        path, _payload = stub.put.await_args.args
        assert path == f"/internal/v1/messages/{self.MESSAGE_ID}"

    def test_state_proxies_patch_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, True)
        app = self._app()
        _injector(
            app,
            MessagesService=MagicMock(),
            TelegramService=MagicMock(),
            Settings=_settings(),
        )
        stub = _client_stub(
            patch={"return_value": {"success": True, "id": self.MESSAGE_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.messages.after_mutation", new=AsyncMock()):
            response = TestClient(app).patch(
                f"/api/messages/{self.MESSAGE_ID}/state", json={"enabled": False}
            )

        assert response.status_code == 200
        path, payload = stub.patch.await_args.args
        assert path == f"/internal/v1/messages/{self.MESSAGE_ID}/state"
        assert payload == {"enabled": False}

    def test_delete_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, True)
        app = self._app()
        _injector(
            app,
            MessagesService=MagicMock(),
            TelegramService=MagicMock(),
            Settings=_settings(),
        )
        stub = _client_stub(
            delete={"return_value": {"success": True, "id": self.MESSAGE_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.messages.after_mutation", new=AsyncMock()):
            response = TestClient(app).delete(f"/api/messages/{self.MESSAGE_ID}")

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.MESSAGE_ID}

    def test_delete_is_404_when_flag_off(self):
        app = self._app()
        _injector(
            app,
            MessagesService=MagicMock(),
            TelegramService=MagicMock(),
            Settings=_settings(),
        )

        response = TestClient(app).delete(f"/api/messages/{self.MESSAGE_ID}")

        assert response.status_code == 404

    def test_create_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        service.create_message = AsyncMock(return_value=self.MESSAGE_ID)
        _injector(
            app,
            MessagesService=service,
            TelegramService=MagicMock(),
            Settings=_settings(),
        )

        response = TestClient(app).post("/api/messages", json=self.PAYLOAD)

        assert response.status_code == 200
        service.create_message.assert_awaited_once()


class TestExtDataMutations:
    USER_ID = "507f1f77bcf86cd799439011"
    DATA_ID = "507f1f77bcf86cd799439012"

    def _app(self):
        from app.routes.ext_data import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_create_proxies_and_broadcasts(self):
        feature_flags.set_enabled(FeatureFlag.EXT_DATA_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.add_ext_data_by_user_id = AsyncMock()
        _injector(app, ExtDataService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"id": "ext1"}})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.ext_data.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).post(
                "/api/ext-data/create",
                json={
                    "user_id": self.USER_ID,
                    "grid_state": True,
                    "received_at": "2026-01-01T10:00:00Z",
                },
            )

        assert response.status_code == 201
        assert response.json() == {"status": "ok", "id": "ext1"}
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/ext-data"
        assert payload["userId"] == self.USER_ID
        assert payload["gridState"] is True
        assert payload["receivedAt"] == "2026-01-01T10:00:00+00:00"
        service.add_ext_data_by_user_id.assert_not_awaited()
        after.assert_awaited_once()

    def test_delete_proxies_and_broadcasts(self):
        feature_flags.set_enabled(FeatureFlag.EXT_DATA_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.delete_ext_data = AsyncMock()
        _injector(app, ExtDataService=service, Settings=_settings())
        stub = _client_stub(
            delete={"return_value": {"success": True, "id": "ext1"}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.ext_data.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).delete(f"/api/ext-data/delete/{self.DATA_ID}")

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}
        path = stub.delete.await_args.args[0]
        assert path == f"/internal/v1/ext-data/{self.DATA_ID}"
        service.delete_ext_data.assert_not_awaited()
        after.assert_awaited_once()

    def test_create_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        service.add_ext_data_by_user_id = AsyncMock(return_value="legacy1")
        _injector(app, ExtDataService=service, Settings=_settings())

        response = TestClient(app).post(
            "/api/ext-data/create",
            json={
                "user_id": self.USER_ID,
                "grid_state": False,
                "received_at": "2026-01-01T10:00:00Z",
            },
        )

        assert response.status_code == 201
        assert response.json() == {"status": "ok", "id": "legacy1"}
        service.add_ext_data_by_user_id.assert_awaited_once()

    def _reporter_app(self):
        from app.routes.ext_data import register
        from app.utils.jwt_dependencies import jwt_reporter_only

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_reporter_only] = lambda: {"sub": "reporter1"}
        return app

    def test_grid_power_proxies_and_broadcasts(self):
        feature_flags.set_enabled(FeatureFlag.EXT_DATA_VIA_PROCESSING, True)
        app = self._reporter_app()
        service = MagicMock()
        service.add_ext_data = AsyncMock()
        _injector(app, ExtDataService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"id": "ext1"}})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.ext_data.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).post(
                "/api/ext-data/grid-power", json={"grid_power": {"state": True}}
            )

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/ext-data/grid-power"
        assert payload == {"userName": "reporter1", "gridState": True}
        service.add_ext_data.assert_not_awaited()
        after.assert_awaited_once()

    def test_grid_power_unknown_user_answers_legacy_500(self):
        feature_flags.set_enabled(FeatureFlag.EXT_DATA_VIA_PROCESSING, True)
        app = self._reporter_app()
        service = MagicMock()
        service.add_ext_data = AsyncMock()
        _injector(app, ExtDataService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": None})

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post(
                "/api/ext-data/grid-power", json={"grid_power": {"state": False}}
            )

        assert response.status_code == 500
        assert response.json()["detail"] == "Failed to update data state"
        service.add_ext_data.assert_not_awaited()

    def test_grid_power_uses_legacy_when_flag_off(self):
        app = self._reporter_app()
        service = MagicMock()
        service.add_ext_data = AsyncMock(return_value="legacy1")
        _injector(app, ExtDataService=service, Settings=_settings())

        response = TestClient(app).post(
            "/api/ext-data/grid-power", json={"grid_power": {"state": True}}
        )

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}
        service.add_ext_data.assert_awaited_once_with(
            user_name="reporter1", grid_state=True
        )


class TestPushTopicMutations:
    def _app(self):
        from app.routes.push import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_set_state_proxies_patch_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.PUSH_TOPICS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.set_topic_state = AsyncMock()
        _injector(app, PushService=service, Settings=_settings())
        stub = _client_stub(
            patch={"return_value": {"success": True, "id": "outages"}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).patch(
                "/api/push/topics/outages/state", json={"enabled": False}
            )

        assert response.status_code == 200
        assert response.json() == {"success": True, "key": "outages"}
        path, payload = stub.patch.await_args.args
        assert path == "/internal/v1/push-topics/outages"
        assert payload == {"enabled": False}
        service.set_topic_state.assert_not_awaited()

    def test_set_state_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        service.set_topic_state = AsyncMock(return_value=True)
        _injector(app, PushService=service, Settings=_settings())

        response = TestClient(app).patch(
            "/api/push/topics/outages/state", json={"enabled": False}
        )

        assert response.status_code == 200
        assert response.json() == {"success": True, "key": "outages"}
        service.set_topic_state.assert_awaited_once()

    def test_delete_device_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.delete_device = AsyncMock()
        _injector(app, PushService=service, Settings=_settings())
        device_id = "507f1f77bcf86cd799439014"
        stub = _client_stub(
            delete={"return_value": {"success": True, "id": device_id}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).delete(f"/api/push/devices/{device_id}")

        assert response.status_code == 200
        assert response.json() == {"success": True}
        path = stub.delete.await_args.args[0]
        assert path == f"/internal/v1/push-devices/{device_id}"
        service.delete_device.assert_not_awaited()

    def test_delete_device_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        service.delete_device = AsyncMock(return_value=True)
        _injector(app, PushService=service, Settings=_settings())

        response = TestClient(app).delete(
            "/api/push/devices/507f1f77bcf86cd799439014"
        )

        assert response.status_code == 200
        assert response.json() == {"success": True}
        service.delete_device.assert_awaited_once()

    def test_register_device_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.register_device = AsyncMock()
        _injector(app, PushService=service, Settings=_settings())
        device = {
            "id": "507f1f77bcf86cd799439014",
            "platform": "android",
            "language": "uk",
            "enabled": True,
            "disabledTopics": [],
            "buildings": [],
            "appVersion": "1.0.0",
            "createdAt": "2026-01-01T10:00:00",
            "lastSeen": "2026-01-01T10:00:00",
        }
        stub = _client_stub(post={"return_value": device})

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post(
                "/api/push/devices",
                json={"token": "tok-1", "platform": "android"},
            )

        assert response.status_code == 200
        assert response.json()["id"] == device["id"]
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/push-devices/register"
        # Full forwarded shape, including Pydantic-synthesized defaults.
        assert payload == {
            "token": "tok-1",
            "platform": "android",
            "language": "uk",
            "appVersion": None,
        }
        service.register_device.assert_not_awaited()

    def test_subscriptions_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.update_subscriptions = AsyncMock()
        _injector(app, PushService=service, Settings=_settings())
        device = {
            "id": "507f1f77bcf86cd799439014",
            "platform": "android",
            "language": "uk",
            "enabled": False,
            "disabledTopics": ["outages"],
            "buildings": [],
            "appVersion": None,
            "createdAt": "2026-01-01T10:00:00",
            "lastSeen": "2026-01-01T10:00:00",
        }
        stub = _client_stub(post={"return_value": device})

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post(
                "/api/push/devices/subscriptions",
                json={"token": "tok-1", "enabled": False, "disabledTopics": ["outages"]},
            )

        assert response.status_code == 200
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/push-devices/subscriptions"
        assert payload["enabled"] is False
        service.update_subscriptions.assert_not_awaited()

    def test_unregister_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.unregister_device = AsyncMock()
        _injector(app, PushService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"success": True}})

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post(
                "/api/push/devices/unregister", json={"token": "tok-1"}
            )

        assert response.status_code == 200
        assert response.json() == {"success": True}
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/push-devices/unregister"
        assert payload == {"token": "tok-1"}
        service.unregister_device.assert_not_awaited()

    def test_register_device_uses_legacy_when_flag_off(self):
        from datetime import datetime

        from app.models.api import PushDeviceResponse

        app = self._app()
        service = MagicMock()
        device = PushDeviceResponse(
            id="507f1f77bcf86cd799439014",
            platform="android",
            language="uk",
            enabled=True,
            disabledTopics=[],
            buildings=[],
            appVersion="1.0.0",
            createdAt=datetime(2026, 1, 1, 10, 0, 0),
            lastSeen=datetime(2026, 1, 1, 10, 0, 0),
        )
        service.register_device = AsyncMock(return_value=device)
        _injector(app, PushService=service, Settings=_settings())

        response = TestClient(app).post(
            "/api/push/devices", json={"token": "tok-1", "platform": "android"}
        )

        assert response.status_code == 200
        service.register_device.assert_awaited_once()


class TestExtDevicePingMutations:
    PAYLOAD = {
        "macAddress": "00:11:22:33:44:55",
        "fwVersion": "1.0.0",
        "fsVersion": "2.0.0",
        "uptime": 3600,
    }

    def _app(self):
        from app.routes.ext_device import register
        from app.utils.jwt_dependencies import jwt_reporter_only

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_reporter_only] = lambda: {"sub": "reporter1"}
        return app

    def test_ping_proxies_and_broadcasts_on_state_change(self):
        feature_flags.set_enabled(FeatureFlag.EXT_DEVICES_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.process_ping_request = AsyncMock()
        _injector(app, IExtDeviceService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"stateChanged": True}})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.ext_device.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).post("/api/ext-device/ping", json=self.PAYLOAD)

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/ext-devices/ping"
        assert payload == {
            "userName": "reporter1",
            "macAddress": "00:11:22:33:44:55",
            "fwVersion": "1.0.0",
            "fsVersion": "2.0.0",
            "uptime": 3600,
        }
        service.process_ping_request.assert_not_awaited()
        assert after.await_count == 2

    def test_ping_without_state_change_skips_public_side_effects(self):
        feature_flags.set_enabled(FeatureFlag.EXT_DEVICES_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.process_ping_request = AsyncMock()
        _injector(app, IExtDeviceService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"stateChanged": False}})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.ext_device.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).post("/api/ext-device/ping", json=self.PAYLOAD)

        assert response.status_code == 200
        after.assert_awaited_once()

    def test_ping_unknown_user_still_answers_ok(self):
        feature_flags.set_enabled(FeatureFlag.EXT_DEVICES_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.process_ping_request = AsyncMock()
        _injector(app, IExtDeviceService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": None})

        with patch.object(admin_reads, "build_client", return_value=stub), \
             patch("app.routes.ext_device.after_mutation", new=AsyncMock()) as after:
            response = TestClient(app).post("/api/ext-device/ping", json=self.PAYLOAD)

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}
        after.assert_not_awaited()
        service.process_ping_request.assert_not_awaited()

    def test_ping_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        service.process_ping_request = AsyncMock()
        _injector(app, IExtDeviceService=service, Settings=_settings())

        response = TestClient(app).post("/api/ext-device/ping", json=self.PAYLOAD)

        assert response.status_code == 200
        service.process_ping_request.assert_awaited_once()


class TestVisitAddMutations:
    def _app(self):
        from app.routes.visit_counter import register

        app = FastAPI()
        register(app)
        return app

    def test_total_proxies_and_broadcasts(self):
        feature_flags.set_enabled(FeatureFlag.VISIT_STATS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.add_visit = AsyncMock()
        service.broadcast_public = AsyncMock()
        _injector(app, VisitCounterService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"success": True}})

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post("/api/visit/add?type=total")

        assert response.status_code == 200
        assert response.json() == {"success": True}
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/visits/add"
        assert payload == {"type": "total"}
        service.add_visit.assert_not_awaited()
        service.broadcast_public.assert_awaited_once_with("visits_updated")

    def test_daily_resolves_date_and_falls_back_to_today(self):
        feature_flags.set_enabled(FeatureFlag.VISIT_STATS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.add_visit = AsyncMock()
        service.broadcast_public = AsyncMock()
        _injector(app, VisitCounterService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"success": True}})

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post("/api/visit/add?type=daily&date=not-a-date")

        assert response.status_code == 200
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/visits/add"
        assert payload["type"] == "daily"
        assert len(payload["date"]) == 10  # resolved to today, ISO format
        service.add_visit.assert_not_awaited()

    def test_unknown_type_broadcasts_without_writing(self):
        feature_flags.set_enabled(FeatureFlag.VISIT_STATS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.add_visit = AsyncMock()
        service.broadcast_public = AsyncMock()
        _injector(app, VisitCounterService=service, Settings=_settings())
        stub = _client_stub(post={"return_value": {"success": True}})

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post("/api/visit/add?type=page_view")

        assert response.status_code == 200
        stub.post.assert_not_awaited()
        service.add_visit.assert_not_awaited()
        service.broadcast_public.assert_awaited_once_with("visits_updated")

    def test_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        service.add_visit = AsyncMock()
        _injector(app, VisitCounterService=service, Settings=_settings())

        response = TestClient(app).post("/api/visit/add?type=total")

        assert response.status_code == 200
        service.add_visit.assert_awaited_once_with("total", None)


class TestStationConnectionMutations:
    CONNECTION_ID = "507f1f77bcf86cd799439013"
    CREATE_PAYLOAD = {
        "name": "Deye cloud",
        "baseUrl": "https://eu1.deyecloud.com",
        "appId": "app-1",
        "appSecret": "secret-1",
        "email": "admin@example.com",
        "password": "password-1",
        "syncStationsOnPoll": True,
    }

    def _app(self):
        from app.routes.station_connections import register

        app = FastAPI()
        register(app)
        app.dependency_overrides[jwt_required] = lambda: {"sub": "admin@example.com"}
        return app

    def test_create_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.create_connection = AsyncMock()
        _injector(app, StationConnectionsService=service, Settings=_settings())
        stub = _client_stub(
            post={"return_value": {"success": True, "id": self.CONNECTION_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).post(
                "/api/station-connections", json=self.CREATE_PAYLOAD
            )

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.CONNECTION_ID}
        path, payload = stub.post.await_args.args
        assert path == "/internal/v1/station-connections"
        assert payload == self.CREATE_PAYLOAD
        service.create_connection.assert_not_awaited()

    def test_update_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.update_connection = AsyncMock()
        _injector(app, StationConnectionsService=service, Settings=_settings())
        stub = _client_stub(
            put={"return_value": {"success": True, "id": self.CONNECTION_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).put(
                f"/api/station-connections/{self.CONNECTION_ID}",
                json=self.CREATE_PAYLOAD,
            )

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.CONNECTION_ID}
        path, payload = stub.put.await_args.args
        assert path == f"/internal/v1/station-connections/{self.CONNECTION_ID}"
        assert payload == self.CREATE_PAYLOAD
        service.update_connection.assert_not_awaited()

    def test_delete_proxies_when_flag_on(self):
        feature_flags.set_enabled(FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING, True)
        app = self._app()
        service = MagicMock()
        service.delete_connection = AsyncMock()
        stations = MagicMock()
        stations.count_by_connection = AsyncMock(return_value=0)
        _injector(
            app,
            StationConnectionsService=service,
            IStationsRepository=stations,
            Settings=_settings(),
        )
        stub = _client_stub(
            delete={"return_value": {"success": True, "id": self.CONNECTION_ID}}
        )

        with patch.object(admin_reads, "build_client", return_value=stub):
            response = TestClient(app).delete(
                f"/api/station-connections/{self.CONNECTION_ID}"
            )

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.CONNECTION_ID}
        path = stub.delete.await_args.args[0]
        assert path == f"/internal/v1/station-connections/{self.CONNECTION_ID}"
        service.delete_connection.assert_not_awaited()
        stations.count_by_connection.assert_not_awaited()

    def test_create_uses_legacy_when_flag_off(self):
        app = self._app()
        service = MagicMock()
        created = MagicMock()
        created.id = self.CONNECTION_ID
        service.create_connection = AsyncMock(return_value=created)
        _injector(app, StationConnectionsService=service, Settings=_settings())

        response = TestClient(app).post(
            "/api/station-connections", json=self.CREATE_PAYLOAD
        )

        assert response.status_code == 200
        assert response.json() == {"success": True, "id": self.CONNECTION_ID}
        service.create_connection.assert_awaited_once()
