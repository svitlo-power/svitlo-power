"""Tests for app/middlewares/session.py."""
from unittest.mock import MagicMock, AsyncMock

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.middlewares.session import SessionMiddleware
from app.services.session import SessionService
from app.settings import Settings
from shared.features import FeatureFlag, feature_flags


class _FakeInjector:
    def __init__(self, settings, session_service=None):
        self._settings = settings
        self._session_service = session_service

    def get(self, cls):
        if cls is SessionService:
            return self._session_service
        return self._settings


def _make_app_with_middleware(settings: Settings, session_service=None):
    app = FastAPI()

    @app.get("/test")
    async def test_endpoint(request: Request):
        return {"session": request.state.session is not None}

    app.add_middleware(SessionMiddleware, settings=settings)
    app.state.injector = _FakeInjector(settings, session_service)
    return app


class TestSessionMiddleware:
    def test_middleware_loads_session_from_cookie(self):
        """SessionMiddleware loads session from cookie and sets request.state.session."""
        settings = Settings(MONGO_URI="mongodb://localhost:27017")
        session_service = MagicMock(spec=SessionService)
        session_service.get = AsyncMock(return_value=None)
        app = _make_app_with_middleware(settings, session_service)

        client = TestClient(app)
        response = client.get("/test")
        assert response.status_code == 200
        assert response.json()["session"] is False

    def test_middleware_excludes_auth_paths_from_csrf(self):
        """Auth paths are excluded from CSRF protection even when OIDC is enabled."""
        settings = Settings(MONGO_URI="mongodb://localhost:27017")
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        settings.ADMIN_CSRF_ENABLED = True
        app = _make_app_with_middleware(settings)

        @app.post("/api/auth/login")
        async def login_endpoint():
            return {"success": True}

        client = TestClient(app)
        response = client.post("/api/auth/login", json={"userName": "u", "password": "p"})
        assert response.status_code == 200

    def test_middleware_requires_csrf_on_state_changing_requests(self):
        """State-changing requests require CSRF token when OIDC is enabled and session exists."""
        settings = Settings(MONGO_URI="mongodb://localhost:27017")
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        settings.ADMIN_CSRF_ENABLED = True
        app = _make_app_with_middleware(settings)

        @app.post("/api/users/save")
        async def save_endpoint():
            return {"success": True}

        mock_session = MagicMock()
        mock_session.csrf_token = "valid-token"
        session_service = MagicMock(spec=SessionService)
        session_service.get = AsyncMock(return_value=mock_session)
        app.state.injector = _FakeInjector(settings, session_service)

        client = TestClient(app)
        response = client.post(
            "/api/users/save",
            json={},
            cookies={settings.ADMIN_SESSION_COOKIE_NAME: "some-session-id"},
        )
        assert response.status_code == 403
        assert "CSRF" in response.json()["detail"]

    def test_middleware_allows_state_changing_without_session(self):
        """State-changing requests without a session are not blocked by CSRF (JWT handles auth)."""
        settings = Settings(MONGO_URI="mongodb://localhost:27017")
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        settings.ADMIN_CSRF_ENABLED = True
        app = _make_app_with_middleware(settings)

        @app.post("/api/users/save")
        async def save_endpoint():
            return {"success": True}

        session_service = MagicMock(spec=SessionService)
        session_service.get = AsyncMock(return_value=None)
        app.state.injector = _FakeInjector(settings, session_service)

        client = TestClient(app)
        response = client.post("/api/users/save", json={})
        assert response.status_code == 200

    def test_middleware_allows_csrf_with_valid_token(self):
        """State-changing requests with valid CSRF token are allowed."""
        settings = Settings(MONGO_URI="mongodb://localhost:27017")
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        settings.ADMIN_CSRF_ENABLED = True
        app = _make_app_with_middleware(settings)

        @app.post("/api/users/save")
        async def save_endpoint():
            return {"success": True}

        mock_session = MagicMock()
        mock_session.csrf_token = "valid-token"
        session_service = MagicMock(spec=SessionService)
        session_service.get = AsyncMock(return_value=mock_session)
        app.state.injector = _FakeInjector(settings, session_service)

        client = TestClient(app)
        response = client.post(
            "/api/users/save",
            json={},
            headers={"X-CSRF-Token": "valid-token"},
            cookies={settings.ADMIN_SESSION_COOKIE_NAME: "some-session-id"},
        )
        assert response.status_code == 200
