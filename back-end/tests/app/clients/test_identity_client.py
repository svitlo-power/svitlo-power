from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

from app.clients.identity import (
    IdentityClient,
    IdentityClientConfig,
    IdentityNotConfiguredError,
    IdentityResponseError,
)
from app.routes.identity_api import call_identity


class FakeResponse:
    def __init__(self, status=200, body=None):
        self.status = status
        self.content_type = "application/json"
        self.body = body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return None

    async def json(self):
        return self.body

    async def text(self):
        return ""


class FakeSession:
    closed = False

    def __init__(self, response):
        self.response = response
        self.request_args = None

    def request(self, *args, **kwargs):
        self.request_args = (args, kwargs)
        return self.response


@pytest.mark.asyncio
async def test_identity_client_authenticates_and_decodes_payload():
    session = FakeSession(FakeResponse(body=[{"id": "user-1"}]))
    client = IdentityClient(
        IdentityClientConfig("http://identity.local", "internal-token"),
        session=session,
    )

    result = await client.get("/internal/v1/users")

    assert result == [{"id": "user-1"}]
    assert session.request_args[0] == ("GET", "http://identity.local/internal/v1/users")
    assert session.request_args[1]["headers"] == {
        "Authorization": "Bearer internal-token"
    }


@pytest.mark.asyncio
async def test_identity_client_fails_closed_without_service_credentials():
    client = IdentityClient(IdentityClientConfig("", None))

    with pytest.raises(IdentityNotConfiguredError):
        await client.get("/internal/v1/users")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("upstream_status", "expected_status"),
    [(400, 400), (404, 404), (409, 409), (503, 503), (401, 502), (500, 502)],
)
async def test_identity_errors_are_mapped_without_fallback(
    upstream_status, expected_status
):
    client = SimpleNamespace(
        get=AsyncMock(
            side_effect=IdentityResponseError(
                upstream_status, "upstream detail"
            )
        ),
        close=AsyncMock(),
    )
    settings = SimpleNamespace()
    with patch("app.routes.identity_api.build_client", return_value=client):
        with pytest.raises(HTTPException) as error:
            await call_identity(settings, "users.read", lambda api: api.get("/users"))

    assert error.value.status_code == expected_status
    assert error.value.detail == (
        "upstream detail"
        if expected_status in (400, 404, 409, 503)
        else "Identity Service request failed"
    )
    client.close.assert_awaited_once()
