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
    ProcessingNotConfiguredError,
    ProcessingResponseError,
    ProcessingTimeoutError,
    ProcessingUnauthorizedError,
    ProcessingUnavailableError,
    build_client,
)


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


def config(base_url: str, token: str | None = "token", timeout: float = 5.0):
    return ProcessingClientConfig(
        base_url=base_url, token=token, timeout_seconds=timeout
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