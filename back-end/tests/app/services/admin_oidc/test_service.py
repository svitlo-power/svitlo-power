"""Tests for the Admin UI BFF OIDC service."""

import hashlib
import json
from base64 import urlsafe_b64encode
from urllib.parse import parse_qs, urlparse
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services.admin_oidc.service import (
    AdminOidcInvalidStateError,
    AdminOidcService,
    AdminOidcTokenError,
    _Tokens,
)


class FakeStore:
    def __init__(self):
        self.values: dict[str, str] = {}

    async def get(self, key: str) -> str | None:
        return self.values.get(key)

    async def set(self, key: str, value: str, ttl_seconds: int) -> None:
        self.values[key] = value

    async def delete(self, key: str) -> None:
        self.values.pop(key, None)


def _settings():
    settings = MagicMock()
    settings.IDENTITY_ISSUER = "https://admin.example.test/api/identity"
    settings.IDENTITY_API_URL = "http://identity.internal"
    settings.IDENTITY_ADMIN_BFF_CLIENT_ID = "admin-bff"
    settings.IDENTITY_ADMIN_BFF_CLIENT_SECRET = "secret"
    settings.ADMIN_UI_BASE_URL = "https://admin.example.test"
    settings.ADMIN_UI_OIDC_SCOPE = "openid profile offline_access"
    settings.ADMIN_UI_SESSION_TTL_SECONDS = 3600
    settings.IDENTITY_ACCESS_TOKEN_TTL_SECONDS = 300
    settings.INTERNAL_API_TIMEOUT_SECONDS = 5.0
    return settings


def _token(exp_seconds: float = 300.0) -> _Tokens:
    return _Tokens(
        access_token="access-1",
        refresh_token="refresh-1",
        id_token="id-1",
        expires_at=__import__("time").time() + exp_seconds,
        sub="sub-1",
    )


@pytest.mark.asyncio
async def test_authorization_redirect_builds_pkce_and_stores_state():
    store = FakeStore()
    service = AdminOidcService(_settings(), store=store)

    url = await service.build_authorization_redirect("/buildings")
    parsed = urlparse(url)
    query = parse_qs(parsed.query)

    assert url.startswith("https://admin.example.test/api/identity/auth?")
    assert query["client_id"] == ["admin-bff"]
    assert query["redirect_uri"] == [
        "https://admin.example.test/api/auth/oidc/callback"
    ]
    assert query["code_challenge_method"] == ["S256"]
    state = query["state"][0]
    stored = json.loads(store.values[f"admin_oidc:state:{state}"])
    verifier = stored["code_verifier"]
    expected_challenge = (
        urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .rstrip(b"=")
        .decode()
    )
    assert query["code_challenge"] == [expected_challenge]
    assert stored["return_url"] == "/buildings"


@pytest.mark.asyncio
async def test_complete_authorization_consumes_state_and_creates_session():
    store = FakeStore()
    service = AdminOidcService(_settings(), store=store)
    url = await service.build_authorization_redirect("/x")
    query = parse_qs(urlparse(url).query)
    state = query["state"][0]
    service._token_request = AsyncMock(return_value=_token())

    session_id, session, return_url = await service.complete_authorization(
        "code-1", state
    )

    assert return_url == "/x"
    assert session["access_token"] == "access-1"
    assert session["refresh_token"] == "refresh-1"
    assert session["csrf_token"]
    assert f"admin_oidc:state:{state}" not in store.values
    stored = json.loads(store.values[f"admin_oidc:session:{session_id}"])
    assert stored["access_token"] == "access-1"


@pytest.mark.asyncio
async def test_complete_authorization_rejects_replayed_state():
    store = FakeStore()
    service = AdminOidcService(_settings(), store=store)
    with pytest.raises(AdminOidcInvalidStateError):
        await service.complete_authorization("code", "missing")


@pytest.mark.asyncio
async def test_refresh_rotates_refresh_token_and_updates_session():
    store = FakeStore()
    service = AdminOidcService(_settings(), store=store)
    service._token_request = AsyncMock(
        return_value=_Tokens(
            access_token="access-2",
            refresh_token="refresh-2",
            id_token=None,
            expires_at=__import__("time").time() + 300,
            sub="sub-1",
        )
    )
    session = {
        "access_token": "old",
        "refresh_token": "refresh-1",
        "expires_at": 0,
        "csrf_token": "csrf",
    }
    await service._store_session("sid", session)

    updated = await service.load_valid_session("sid")

    assert updated["access_token"] == "access-2"
    assert updated["refresh_token"] == "refresh-2"
    stored = json.loads(store.values["admin_oidc:session:sid"])
    assert stored["refresh_token"] == "refresh-2"
    service._token_request.assert_awaited_once_with(
        {"grant_type": "refresh_token", "refresh_token": "refresh-1"}
    )


@pytest.mark.asyncio
async def test_invalid_refresh_deletes_session():
    store = FakeStore()
    service = AdminOidcService(_settings(), store=store)
    service._token_request = AsyncMock(side_effect=AdminOidcTokenError("invalid_grant"))
    await service._store_session(
        "sid",
        {
            "access_token": "old",
            "refresh_token": "refresh-1",
            "expires_at": 0,
            "csrf_token": "csrf",
        },
    )

    assert await service.load_valid_session("sid") is None
    assert "admin_oidc:session:sid" not in store.values
