"""Tests for the Admin UI BFF OIDC service."""

import json
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services.admin_oidc.service import (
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

    async def set_if_exists(
        self, key: str, value: str, ttl_seconds: int
    ) -> bool:
        if key not in self.values:
            return False
        self.values[key] = value
        return True

    async def set_if_absent(
        self, key: str, value: str, ttl_seconds: int
    ) -> bool:
        if key in self.values:
            return False
        self.values[key] = value
        return True

    async def delete(self, key: str) -> None:
        self.values.pop(key, None)


def _settings():
    settings = MagicMock()
    settings.IDENTITY_ISSUER = "https://admin.example.test"
    settings.IDENTITY_API_URL = "http://identity.internal"
    settings.IDENTITY_ADMIN_BFF_CLIENT_ID = "admin-bff"
    settings.IDENTITY_ADMIN_BFF_CLIENT_SECRET = "secret"
    settings.ADMIN_UI_BASE_URL = "https://admin.example.test"
    settings.ADMIN_UI_OIDC_SCOPE = "openid profile offline_access"
    settings.ADMIN_UI_SESSION_TTL_SECONDS = 3600
    settings.IDENTITY_ACCESS_TOKEN_TTL_SECONDS = 300
    settings.INTERNAL_API_TIMEOUT_SECONDS = 5.0
    return settings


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


@pytest.mark.asyncio
async def test_refresh_does_not_resurrect_logged_out_session():
    store = FakeStore()
    service = AdminOidcService(_settings(), store=store)
    service._store_session = AsyncMock()

    async def slow_refresh(_form):
        store.values.pop("admin_oidc:session:sid", None)
        return _Tokens(
            access_token="access-2",
            refresh_token="refresh-2",
            id_token=None,
            expires_at=__import__("time").time() + 300,
            sub="sub-1",
        )

    service._token_request = AsyncMock(side_effect=slow_refresh)
    store.values["admin_oidc:session:sid"] = json.dumps(
        {
            "access_token": "old",
            "refresh_token": "refresh-1",
            "expires_at": 0,
            "csrf_token": "csrf",
        }
    )

    assert await service.refresh_session("sid") is None
    assert "admin_oidc:session:sid" not in store.values
