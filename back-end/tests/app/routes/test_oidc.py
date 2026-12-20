"""Tests for app/routes/oidc.py."""

from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routes.oidc import register
from app.settings import Settings
from shared.features import FeatureFlag, feature_flags


class _FakeInjector:
    def __init__(self, settings):
        self._settings = settings

    def get(self, cls):
        return self._settings


def _make_app_with_oidc(settings: Settings):
    app = FastAPI()
    register(app)
    app.state.settings = settings
    app.state.injector = _FakeInjector(settings)
    return app


class TestOIDCRoutes:
    def test_register_adds_routes(self):
        app = FastAPI()
        register(app)
        routes = [r.path for r in app.routes]
        assert "/api/auth/oidc/authorize" in routes
        assert "/api/auth/oidc/callback" in routes
        assert "/api/auth/oidc/refresh" in routes
        assert "/api/auth/oidc/logout" in routes
        assert "/api/auth/oidc/session" in routes
        assert "/api/auth/oidc/csrf-token" in routes
        assert "/api/auth/oidc/proxy/{path:path}" in routes

    def test_authorize_returns_404_when_oidc_disabled(self):
        settings = Settings(MONGO_URI="mongodb://localhost:27017")
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)
        app = _make_app_with_oidc(settings)
        client = TestClient(app)
        response = client.get("/api/auth/oidc/authorize")
        assert response.status_code == 404

    def test_proxy_returns_404_for_non_oidc_paths(self):
        settings = Settings(MONGO_URI="mongodb://localhost:27017")
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        app = _make_app_with_oidc(settings)
        client = TestClient(app)
        response = client.get("/api/auth/oidc/proxy/internal/v1/users")
        assert response.status_code == 404

    def test_session_returns_false_without_cookie(self):
        settings = Settings(MONGO_URI="mongodb://localhost:27017")
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        app = _make_app_with_oidc(settings)
        client = TestClient(app)
        response = client.get("/api/auth/oidc/session")
        assert response.status_code == 200
        assert response.json()["authenticated"] is False
