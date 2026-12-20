"""Tests for the Processing internal API client.

The client's contract is about failure modes, not happy paths: a proxy that
conflates 401 with 503 turns a deployment misconfiguration into a phantom
authentication bug, and one that retries writes can apply them twice.
"""

import asyncio
from types import SimpleNamespace

import aiohttp
import pytest
from aiohttp import web

from app.clients import (
    ProcessingClient,
    ProcessingClientConfig,
    ProcessingIdentityExchangeError,
    ProcessingIdentityUnavailableError,
    ProcessingNotConfiguredError,
    ProcessingResponseError,
    ProcessingTimeoutError,
    ProcessingUnauthorizedError,
    ProcessingUnavailableError,
    build_client,
)
from app.clients import processing as processing_module


async def serve(handler):
    """Starts an aiohttp app on an ephemeral port and returns (runner, base URL)."""
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", handler)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    return runner, f"http://127.0.0.1:{port}"


def config(
    base_url: str,
    token: str | None = "token",
    timeout: float = 5.0,
    **kwargs,
):
    return ProcessingClientConfig(
        base_url=base_url, token=token, timeout_seconds=timeout, **kwargs
    )


async def test_empty_body_decodes_to_none():
    """NestJS serializes a `null` return as an empty body.

    Single-item Processing reads answer `null` for "absent"; the client must
    surface that as None, not as an empty string, or proxy callers cannot
    translate it to their legacy 404.
    """

    async def handler(request):
        return web.Response(status=200, text="")

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            assert await client.get("/internal/v1/buildings/507f1f77bcf86cd799439011") is None
    finally:
        await runner.cleanup()


async def test_get_sends_the_bearer_token():
    seen = {}

    async def handler(request):
        seen["auth"] = request.headers.get("Authorization")
        return web.json_response({"ok": True})

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            assert await client.get("/internal/v1/bots") == {"ok": True}
    finally:
        await runner.cleanup()

    assert seen["auth"] == "Bearer token"


async def test_a_mutation_forwards_actor_and_request_id():
    """Phase 6.2b (#218): writes carry the acting admin for the audit row."""
    seen = {}

    async def handler(request):
        seen["actor"] = request.headers.get("X-Actor-Sub")
        seen["request_id"] = request.headers.get("X-Request-Id")
        return web.json_response({"ok": True})

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            await client.post(
                "/internal/v1/buildings",
                {"name": {"en": "Home"}},
                actor_sub="admin@example.com",
                request_id="req-42",
            )
    finally:
        await runner.cleanup()

    assert seen["actor"] == "admin@example.com"
    assert seen["request_id"] == "req-42"


async def test_a_missing_token_fails_before_any_request():
    async def handler(request):  # pragma: no cover - must not be reached
        raise AssertionError("no request should be made")

    runner, base_url = await serve(handler)
    try:
        client = ProcessingClient(config(base_url, token=None))
        with pytest.raises(ProcessingNotConfiguredError):
            await client.get("/internal/v1/bots")
    finally:
        await runner.cleanup()


async def test_401_is_not_conflated_with_503():
    """The Processor fails closed with 401; the back-end uses 503.

    A client that maps both to one error cannot tell "wrong shared secret" from
    "the back-end has no token configured", which are different fixes.
    """

    async def handler(request):
        return web.json_response({"message": "nope"}, status=401)

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            with pytest.raises(ProcessingUnauthorizedError):
                await client.get("/internal/v1/bots")
    finally:
        await runner.cleanup()


async def test_503_maps_to_unavailable():
    async def handler(request):
        return web.json_response({}, status=503)

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            with pytest.raises(ProcessingUnavailableError):
                await client.get("/internal/v1/bots")
    finally:
        await runner.cleanup()


async def test_503_audit_failed_maps_to_response_error():
    """A mutation saved but not audited answers 503 + `audit_failed`.

    That must surface as a response error carrying the 503 and the upstream
    detail, not as "Processing is unavailable" — the write landed, and the
    caller must be told not to retry blindly.
    """

    async def handler(request):
        return web.json_response(
            {
                "message": "Mutation saved but the audit write failed",
                "audit_failed": True,
                "error": "Service Unavailable",
                "statusCode": 503,
            },
            status=503,
        )

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            with pytest.raises(ProcessingResponseError) as excinfo:
                await client.post("/internal/v1/buildings", {})
        assert excinfo.value.status == 503
        assert "audit write failed" in (excinfo.value.detail or "")
    finally:
        await runner.cleanup()


async def test_504_maps_to_timeout():
    async def handler(request):
        return web.json_response({}, status=504)

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            with pytest.raises(ProcessingTimeoutError):
                await client.get("/internal/v1/bots")
    finally:
        await runner.cleanup()


async def test_a_slow_processor_is_bounded_by_the_timeout():
    async def handler(request):
        await asyncio.sleep(5)
        return web.json_response({})  # pragma: no cover

    runner, base_url = await serve(handler)
    try:
        client = ProcessingClient(config(base_url, timeout=0.05))
        with pytest.raises(ProcessingTimeoutError):
            await client.get("/internal/v1/bots")
    finally:
        await runner.cleanup()


async def test_an_unexpected_status_is_a_response_error():
    async def handler(request):
        return web.json_response({"message": "boom"}, status=500)

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            with pytest.raises(ProcessingResponseError) as error:
                await client.get("/internal/v1/bots")
        assert error.value.status == 500
        assert "boom" in str(error.value)
        # The extracted upstream message rides along for proxy handlers.
        assert error.value.detail == "boom"
    finally:
        await runner.cleanup()


async def test_a_write_is_not_retried():
    """A retried write can be applied twice, so the client must send once."""
    attempts = {"count": 0}

    async def handler(request):
        attempts["count"] += 1
        return web.json_response({}, status=500)

    runner, base_url = await serve(handler)
    try:
        async with ProcessingClient(config(base_url)) as client:
            with pytest.raises(ProcessingResponseError):
                await client.post("/internal/v1/bots", {"token": "t"})
    finally:
        await runner.cleanup()

    assert attempts["count"] == 1


async def test_build_client_reads_the_settings():
    settings = SimpleNamespace(
        PROCESSING_API_URL="http://processor:8100",
        INTERNAL_API_TOKEN="secret",
        INTERNAL_API_TIMEOUT_SECONDS=2.5,
    )
    client = build_client(settings)
    assert client._config.base_url == "http://processor:8100"
    assert client._config.token == "secret"
    assert client._config.timeout_seconds == 2.5


async def test_build_client_requires_a_base_url():
    settings = SimpleNamespace(PROCESSING_API_URL=None, INTERNAL_API_TOKEN="secret")
    with pytest.raises(ProcessingNotConfiguredError):
        build_client(settings)


async def test_a_supplied_session_is_reused():
    async def handler(request):
        return web.json_response({"ok": True})

    runner, base_url = await serve(handler)
    try:
        async with aiohttp.ClientSession() as session:
            client = ProcessingClient(config(base_url), session=session)
            assert await client.get("/internal/v1/bots") == {"ok": True}
            # The caller owns the session, so closing the client must not.
            assert not session.closed
    finally:
        await runner.cleanup()


async def test_oidc_subject_token_is_exchanged_and_sent_with_service_identity():
    processing_module._EXCHANGED_TOKENS.clear()
    identity_seen = {}
    processing_seen = {}

    async def identity_handler(request):
        identity_seen["authorization"] = request.headers.get("Authorization")
        identity_seen["form"] = dict(await request.post())
        return web.json_response(
            {"access_token": "processing-access-token", "expires_in": 300}
        )

    async def processing_handler(request):
        processing_seen["authorization"] = request.headers.get("Authorization")
        processing_seen["internal_token"] = request.headers.get("X-Internal-Token")
        return web.json_response({"ok": True})

    identity_runner, identity_url = await serve(identity_handler)
    processing_runner, processing_url = await serve(processing_handler)
    subject_token = "oidc-user-token-for-exchange-test"
    client_config = config(
        processing_url,
        delegated_token=subject_token,
        identity_api_url=identity_url,
        identity_client_id="admin-bff",
        identity_client_secret="test-secret",
    )
    try:
        async with ProcessingClient(client_config) as client:
            assert await client.get("/internal/v1/buildings") == {"ok": True}
    finally:
        await identity_runner.cleanup()
        await processing_runner.cleanup()
        processing_module._EXCHANGED_TOKENS.clear()

    assert identity_seen["authorization"].startswith("Basic ")
    assert identity_seen["form"] == {
        "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
        "subject_token": subject_token,
        "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "requested_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "audience": "processing",
        "scope": "domain:read domain:write",
    }
    assert processing_seen == {
        "authorization": "Bearer processing-access-token",
        "internal_token": "token",
    }


async def test_cached_processing_token_survives_identity_outage():
    processing_module._EXCHANGED_TOKENS.clear()
    exchange_count = {"count": 0}

    async def identity_handler(_request):
        exchange_count["count"] += 1
        return web.json_response(
            {"access_token": "cached-processing-token", "expires_in": 300}
        )

    async def processing_handler(_request):
        return web.json_response({"ok": True})

    identity_runner, identity_url = await serve(identity_handler)
    processing_runner, processing_url = await serve(processing_handler)
    subject_token = "cached-oidc-token-for-outage-test"
    client_config = config(
        processing_url,
        delegated_token=subject_token,
        identity_api_url=identity_url,
        identity_client_id="admin-bff",
        identity_client_secret="test-secret",
    )
    try:
        async with ProcessingClient(client_config) as client:
            assert await client.get("/internal/v1/buildings") == {"ok": True}
        await identity_runner.cleanup()
        async with ProcessingClient(client_config) as client:
            assert await client.get("/internal/v1/buildings") == {"ok": True}
        assert exchange_count["count"] == 1
    finally:
        await identity_runner.cleanup()
        await processing_runner.cleanup()
        processing_module._EXCHANGED_TOKENS.clear()


async def test_identity_outage_without_cached_exchange_fails_as_unavailable():
    processing_module._EXCHANGED_TOKENS.clear()
    processing_runner, processing_url = await serve(
        lambda _request: web.json_response({"ok": True})
    )
    client_config = config(
        processing_url,
        delegated_token="new-oidc-token-no-cached-exchange",
        identity_api_url="http://127.0.0.1:1",
        identity_client_id="admin-bff",
        identity_client_secret="test-secret",
        timeout=0.1,
    )
    try:
        async with ProcessingClient(client_config) as client:
            with pytest.raises(ProcessingIdentityUnavailableError):
                await client.get("/internal/v1/buildings")
    finally:
        await processing_runner.cleanup()
        processing_module._EXCHANGED_TOKENS.clear()


@pytest.mark.parametrize(
    ("status", "oauth_error"),
    [(400, "invalid_grant"), (401, "invalid_client")],
)
async def test_identity_exchange_preserves_oauth_error_code(status, oauth_error):
    async def identity_handler(_request):
        return web.json_response(
            {"error": oauth_error, "error_description": "exchange rejected"},
            status=status,
        )

    identity_runner, identity_url = await serve(identity_handler)
    client_config = config(
        "http://processor:8100",
        delegated_token="subject-token",
        identity_api_url=identity_url,
        identity_client_id="admin-bff",
        identity_client_secret="test-secret",
    )
    try:
        async with ProcessingClient(client_config) as client:
            with pytest.raises(ProcessingIdentityExchangeError) as exc_info:
                await client.get("/internal/v1/buildings")
        assert exc_info.value.status == status
        assert exc_info.value.error_code == oauth_error
    finally:
        await identity_runner.cleanup()


async def test_build_client_carries_request_scoped_oidc_subject_token():
    from app.utils.delegation_context import oidc_subject_token

    settings = SimpleNamespace(
        PROCESSING_API_URL="http://processor:8100",
        INTERNAL_API_TOKEN="service-token",
        INTERNAL_API_TIMEOUT_SECONDS=3,
        IDENTITY_API_URL="http://identity:8200",
        IDENTITY_ADMIN_BFF_CLIENT_ID="admin-bff",
        IDENTITY_ADMIN_BFF_CLIENT_SECRET="client-secret",
        IDENTITY_PROCESSING_AUDIENCE="processing",
    )
    context = oidc_subject_token.set("incoming-oidc-token")
    try:
        client = build_client(settings)
    finally:
        oidc_subject_token.reset(context)

    assert client._config.delegated_token == "incoming-oidc-token"