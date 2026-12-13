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
        path = stub.patch.await_args.args[0]
        assert path == f"/internal/v1/buildings/{self.BUILDING_ID}"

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
