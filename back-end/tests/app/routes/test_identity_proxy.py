"""Tests for the browser-facing Identity OIDC relay."""

from unittest.mock import MagicMock

import aiohttp
from aiohttp import web
import httpx
import pytest
from fastapi import FastAPI

from app.routes.identity_proxy import (
    _rewrite_location,
    _rewrite_set_cookie,
    _upstream_path,
    register,
)
from shared.features import FeatureFlag, feature_flags


def _settings(identity_url: str = "http://identity.internal"):
    settings = MagicMock()
    settings.IDENTITY_API_URL = identity_url
    settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0
    settings.ADMIN_UI_BASE_URL = "http://admin.test"
    return settings


def _app(settings) -> FastAPI:
    app = FastAPI()
    register(app)
    injector = MagicMock()
    injector.get = MagicMock(return_value=settings)
    app.state.injector = injector
    return app


def test_upstream_path_strips_public_proxy_prefix():
    assert _upstream_path("auth") == "/auth"
    assert _upstream_path("session/end") == "/session/end"
    assert _upstream_path("interaction/abc") == "/interaction/abc"


def test_rewrite_set_cookie_prefixes_public_identity_path():
    assert _rewrite_set_cookie(
        "_interaction_resume=abc; Path=/auth/token; HttpOnly"
    ) == "_interaction_resume=abc; Path=/api/identity/auth/token; HttpOnly"
    assert _rewrite_set_cookie(
        "oidc_session=abc; Path=/api/identity; HttpOnly"
    ) == "oidc_session=abc; Path=/api/identity; HttpOnly"
    assert _rewrite_set_cookie(
        "oidc_session=abc; Path=/; HttpOnly"
    ) == "oidc_session=abc; Path=/; HttpOnly"


def test_rewrite_location_prefixes_public_identity_path():
    settings = _settings()
    settings.ADMIN_UI_BASE_URL = "https://admin.example.test"
    assert _rewrite_location("/auth/resume", settings) == (
        "/api/identity/auth/resume"
    )
    assert _rewrite_location(
        "https://admin.example.test/auth/resume", settings
    ) == "https://admin.example.test/api/identity/auth/resume"
    assert _rewrite_location(
        "https://admin.example.test/api/identity/interaction/abc", settings
    ) == "https://admin.example.test/api/identity/interaction/abc"
    assert _rewrite_location(
        "https://admin.example.test/api/auth/oidc/callback?code=1", settings
    ) == "https://admin.example.test/api/auth/oidc/callback?code=1"


@pytest.mark.asyncio
async def test_relay_requires_feature_flag():
    feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)
    transport = httpx.ASGITransport(app=_app(_settings()))
    async with httpx.AsyncClient(
        transport=transport, base_url="http://admin.test"
    ) as client:
        response = await client.get("/api/identity/auth")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_relay_redirects_interaction_to_admin_ui_login():
    feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
    try:
        transport = httpx.ASGITransport(app=_app(_settings()))
        async with httpx.AsyncClient(
            transport=transport, base_url="http://admin.test"
        ) as client:
            response = await client.get(
                "/api/identity/interaction/uid-1",
                follow_redirects=False,
            )
    finally:
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)
    assert response.status_code == 302
    assert response.headers["location"] == (
        "/login?oidcInteraction=uid-1"
    )


@pytest.mark.asyncio
async def test_relay_refuses_internal_identity_api():
    feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
    try:
        transport = httpx.ASGITransport(app=_app(_settings()))
        async with httpx.AsyncClient(
            transport=transport, base_url="http://admin.test"
        ) as client:
            for path in (
                "/api/identity/internal/v1/users",
                "/api/identity/token",
                "/api/identity/.well-known/openid-configuration",
            ):
                response = await client.get(path)
                assert response.status_code == 404
    finally:
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)


@pytest.mark.asyncio
async def test_relay_forwards_browser_request_and_returns_cookies():
    feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
    seen = {}

    async def authorize(request: web.Request):
        seen["path"] = request.path
        seen["query"] = request.query_string
        seen["cookie"] = request.headers.get("cookie")
        raise web.HTTPFound(
            location="http://admin.test/api/identity/interaction/abc",
            headers={
                "Set-Cookie": "oidc_session=xyz; Path=/api/identity; HttpOnly"
            },
        )

    upstream_app = web.Application()
    upstream_app.router.add_get("/auth", authorize)
    runner = web.AppRunner(upstream_app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]

    try:
        transport = httpx.ASGITransport(
            app=_app(_settings(f"http://127.0.0.1:{port}"))
        )
        async with httpx.AsyncClient(
            transport=transport, base_url="http://admin.test"
        ) as client:
            response = await client.get(
                "/api/identity/auth?client_id=admin-bff",
                headers={"Cookie": "browser=1"},
                follow_redirects=False,
            )
    finally:
        await runner.cleanup()
        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)

    assert response.status_code == 302
    assert response.headers["location"] == (
        "http://admin.test/api/identity/interaction/abc"
    )
    assert "oidc_session=xyz" in response.headers["set-cookie"]
    assert seen == {
        "path": "/auth",
        "query": "client_id=admin-bff",
        "cookie": "browser=1",
    }
