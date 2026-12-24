"""Tests for the Admin UI OIDC BFF routes."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routes.admin_oidc import register
from shared.features import FeatureFlag, feature_flags


def _settings():
    settings = MagicMock()
    settings.ADMIN_UI_SESSION_COOKIE_NAME = "svitlo_admin_session"
    settings.ADMIN_UI_SESSION_TTL_SECONDS = 3600
    settings.ADMIN_UI_SESSION_COOKIE_SECURE = True
    settings.IDENTITY_ISSUER = "https://admin.example.test/api/identity"
    settings.IDENTITY_API_URL = "http://identity.internal"
    settings.IDENTITY_ADMIN_BFF_CLIENT_ID = "admin-bff"
    settings.IDENTITY_ADMIN_BFF_CLIENT_SECRET = "secret"
    settings.ADMIN_UI_BASE_URL = "https://admin.example.test"
    settings.INTERNAL_API_TIMEOUT_SECONDS = 5.0
    return settings


def _client(settings=None):
    app = FastAPI()
    register(app)
    injector = MagicMock()
    injector.get = MagicMock(return_value=settings or _settings())
    app.state.injector = injector
    return TestClient(app)


@pytest.fixture(autouse=True)
def reset_flag():
    feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
    yield
    feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)


def test_session_returns_unauthenticated_without_cookie():
    response = _client().get("/api/auth/oidc/session")
    assert response.status_code == 200
    assert response.json() == {"authenticated": False}


def test_login_redirects_to_identity_authorization():
    service = MagicMock()
    service.build_authorization_redirect = AsyncMock(
        return_value="https://admin.example.test/api/identity/auth?x=1"
    )
    with patch("app.routes.admin_oidc.build_service", return_value=service):
        response = _client().get(
            "/api/auth/oidc/login?returnUrl=/users", follow_redirects=False
        )
    assert response.status_code == 302
    assert response.headers["location"] == (
        "https://admin.example.test/api/identity/auth?x=1"
    )
    service.build_authorization_redirect.assert_awaited_once_with("/users")


def test_callback_sets_host_only_secure_httponly_session_cookie():
    service = MagicMock()
    service.complete_authorization = AsyncMock(
        return_value=("sid-1", {"csrf_token": "csrf"}, "/users")
    )
    with patch("app.routes.admin_oidc.build_service", return_value=service):
        response = _client().get(
            "/api/auth/oidc/callback?code=abc&state=xyz",
            follow_redirects=False,
        )
    assert response.status_code == 302
    assert response.headers["location"] == "/users"
    cookie = response.headers["set-cookie"]
    assert "svitlo_admin_session=sid-1" in cookie
    assert "HttpOnly" in cookie
    assert "Secure" in cookie
    assert "Path=/" in cookie
    assert "SameSite=lax" in cookie
    assert "Domain=" not in cookie


def test_logout_requires_csrf_for_existing_session():
    service = MagicMock()
    service.is_configured = True
    service.end_session_url.return_value = "https://example.test/end"
    service.get_session = AsyncMock(
        return_value={"csrf_token": "csrf-token"}
    )
    service.revoke_session = AsyncMock()
    client = _client()
    client.cookies.set("svitlo_admin_session", "sid-1")

    with patch("app.routes.admin_oidc.build_service", return_value=service):
        response = client.post("/api/auth/oidc/logout")

    assert response.status_code == 403
    service.revoke_session.assert_not_awaited()


def test_logout_revokes_session_and_clears_cookie():
    service = MagicMock()
    service.is_configured = True
    service.end_session_url.return_value = "https://example.test/end"
    service.get_session = AsyncMock(
        return_value={"csrf_token": "csrf-token"}
    )
    service.revoke_session = AsyncMock()
    client = _client()
    client.cookies.set("svitlo_admin_session", "sid-1")

    with patch("app.routes.admin_oidc.build_service", return_value=service):
        response = client.post(
            "/api/auth/oidc/logout",
            headers={"X-CSRF-Token": "csrf-token"},
        )

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert response.json()["endSessionUrl"] == "https://example.test/end"
    service.revoke_session.assert_awaited_once_with("sid-1")
    assert "svitlo_admin_session=" in response.headers["set-cookie"]


def test_oidc_routes_are_hidden_when_flag_disabled():
    feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)
    response = _client().get("/api/auth/oidc/session")
    assert response.status_code == 404
