"""Typed client for the Processing internal API.

The back-end is the only caller of the Processor's ``/internal/v1`` surface. It
keeps the admin JWT check and forwards the acting admin's ``sub`` for the audit
log; the Processor does the domain work.

Design constraints, all of them deliberate:

* **Bounded timeouts.** Every call is wrapped in a timeout derived from
  ``INTERNAL_API_TIMEOUT_SECONDS``. A hung Processor must not pin a request.
* **No automatic write retries.** A retried ``POST``/``PATCH``/``PUT`` can be
  applied twice. Callers decide whether a retry is safe; this client never
  retries on their behalf.
* **401, 503 and 504 stay distinct.** The Processor answers **401** for a
  missing or wrong token *and* when ``INTERNAL_API_TOKEN`` is unset — it fails
  closed. The back-end's own ``require_internal_token`` answers **503** when
  *it* has no token configured. Conflating them turns a misconfiguration into
  an authentication bug, so each raises its own error type.
* **Actor forwarding (Phase 6.2b, #218).** Mutation calls carry the acting
  admin's JWT ``sub`` in ``X-Actor-Sub`` and the request correlation id in
  ``X-Request-Id`` so the Processing can write its audit row. Reads do not
  need them and do not send them.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

import aiohttp

logger = logging.getLogger(__name__)


class ProcessingClientError(RuntimeError):
    """Base class for every failure talking to the Processor."""


class ProcessingNotConfiguredError(ProcessingClientError):
    """The back-end has no ``INTERNAL_API_TOKEN`` to send.

    Distinct from :class:`ProcessingUnauthorizedError`: nothing was sent, so
    the Processor never saw the request. The back-end's own
    ``require_internal_token`` answers ``503`` in this state.
    """


class ProcessingUnauthorizedError(ProcessingClientError):
    """The Processor answered ``401``.

    Either the token is wrong or the Processor has none configured — it fails
    closed, so both look identical from here. This is an error either way, but
    it is *not* the same condition as :class:`ProcessingNotConfiguredError`.
    """


class ProcessingUnavailableError(ProcessingClientError):
    """The Processor answered ``503``."""


class ProcessingTimeoutError(ProcessingClientError):
    """The Processor did not answer within the configured timeout, or reported
    a dependency timeout of its own (``504``)."""


class ProcessingResponseError(ProcessingClientError):
    """The Processor answered with an unexpected status or malformed body.

    ``detail`` carries the upstream error message extracted from the
    Processing error body, so proxy handlers can forward it as the legacy
    ``detail`` string instead of the prefixed exception text.
    """

    def __init__(
        self, message: str, status: int | None = None, detail: str | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.detail = detail


@dataclass(frozen=True)
class ProcessingClientConfig:
    """Configuration for :class:`ProcessingClient`."""

    base_url: str
    token: str | None
    timeout_seconds: float = 10.0

    @property
    def is_configured(self) -> bool:
        return bool(self.token)


class ProcessingClient:
    """Typed, fail-fast client for the Processor's internal API.

    The client is intentionally thin: it owns transport concerns (auth header,
    timeout, error mapping) and nothing else. Domain mapping belongs to the
    services that call it, so a contract change is visible in one place.

    Session contract: one client serves sequential requests only. A client
    built without a session owns one lazily (created on first request,
    recreated if found closed) and `close()` releases it; concurrent
    requests on one client could race session creation, so parallel callers
    must each build their own client (the message-processor tick reuses one
    client sequentially, which is the intended pattern).
    """

    def __init__(
        self,
        config: ProcessingClientConfig,
        session: aiohttp.ClientSession | None = None,
    ) -> None:
        self._config = config
        self._session = session
        self._owns_session = session is None

    # -- lifecycle ---------------------------------------------------------

    async def __aenter__(self) -> "ProcessingClient":
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.close()

    async def close(self) -> None:
        if self._owns_session and self._session is not None:
            await self._session.close()
            self._session = None

    # -- public API --------------------------------------------------------

    async def get(
        self,
        path: str,
        params: Mapping[str, Any] | None = None,
    ) -> Any:
        """``GET`` an internal route and return the decoded JSON body."""
        return await self._request("GET", path, params=params)

    async def post(
        self,
        path: str,
        payload: Mapping[str, Any],
        actor_sub: str | None = None,
        request_id: str | None = None,
    ) -> Any:
        """``POST`` a payload.

        Never retried: a write that succeeded but whose response was lost would
        be applied twice.
        """
        return await self._request(
            "POST", path, json=payload, actor_sub=actor_sub, request_id=request_id
        )

    async def patch(
        self,
        path: str,
        payload: Mapping[str, Any],
        actor_sub: str | None = None,
        request_id: str | None = None,
    ) -> Any:
        """``PATCH`` a payload. Never retried."""
        return await self._request(
            "PATCH", path, json=payload, actor_sub=actor_sub, request_id=request_id
        )

    async def put(
        self,
        path: str,
        payload: Mapping[str, Any],
        actor_sub: str | None = None,
        request_id: str | None = None,
    ) -> Any:
        """``PUT`` a payload. Never retried."""
        return await self._request(
            "PUT", path, json=payload, actor_sub=actor_sub, request_id=request_id
        )

    async def delete(
        self,
        path: str,
        actor_sub: str | None = None,
        request_id: str | None = None,
    ) -> Any:
        """``DELETE`` a route. Never retried."""
        return await self._request(
            "DELETE", path, actor_sub=actor_sub, request_id=request_id
        )

    # -- internals ---------------------------------------------------------

    async def _request(
        self,
        method: str,
        path: str,
        params: Mapping[str, Any] | None = None,
        json: Mapping[str, Any] | None = None,
        actor_sub: str | None = None,
        request_id: str | None = None,
    ) -> Any:
        if not self._config.is_configured:
            # Fail before opening a connection: the Processor would answer 401
            # anyway, and reporting that as an auth failure would be misleading.
            raise ProcessingNotConfiguredError(
                "INTERNAL_API_TOKEN is not configured; the Processing client "
                "cannot authenticate"
            )

        session = self._session
        if session is None or session.closed:
            # A caller that did not supply a session gets a short-lived one, so
            # a one-off call cannot leak a connector.
            session = aiohttp.ClientSession()
            self._session = session
            self._owns_session = True

        url = f"{self._config.base_url.rstrip('/')}/{path.lstrip('/')}"
        headers = {"Authorization": f"Bearer {self._config.token}"}
        if actor_sub:
            headers["X-Actor-Sub"] = actor_sub
        if request_id:
            headers["X-Request-Id"] = request_id

        try:
            async with asyncio.timeout(self._config.timeout_seconds):
                async with session.request(
                    method,
                    url,
                    params=params,
                    json=json,
                    headers=headers,
                ) as response:
                    return await self._decode(response)
        except asyncio.TimeoutError as error:
            logger.warning("Processing %s %s timed out", method, path)
            raise ProcessingTimeoutError(
                f"Processing {method} {path} timed out after "
                f"{self._config.timeout_seconds}s"
            ) from error
        except aiohttp.ClientError as error:
            logger.warning("Processing %s %s failed: %s", method, path, error)
            raise ProcessingClientError(
                f"Processing {method} {path} failed: {error}"
            ) from error

    async def _decode(self, response: aiohttp.ClientResponse) -> Any:
        status = response.status

        if status == 401:
            # The Processor fails closed: wrong token *or* no token configured.
            raise ProcessingUnauthorizedError(
                "Processing rejected the internal token (401). The Processor "
                "fails closed when INTERNAL_API_TOKEN is unset, so check both "
                "sides carry the same value."
            )
        if status == 503:
            # A mutation whose audit write failed answers 503 with
            # `audit_failed: true`: the write landed but is unaudited, which
            # must not be conflated with "Processing is down". Surface it as
            # a response error so the proxy forwards the 503 + detail.
            body = await self._errorBody(response)
            if isinstance(body, Mapping) and body.get("audit_failed"):
                detail = str(body.get("message") or body)[:200]
                raise ProcessingResponseError(
                    f"Processing returned 503: {detail}", 503, detail
                )
            raise ProcessingUnavailableError("Processing is unavailable (503)")
        if status == 504:
            # A dependency of the Processor timed out. Distinct from our own
            # timeout: the request reached the Processor and it gave up.
            raise ProcessingTimeoutError(
                "Processing reported a dependency timeout (504)"
            )
        if status >= 400:
            detail = await self._errorDetail(response)
            raise ProcessingResponseError(
                f"Processing returned {status}: {detail}", status, detail
            )

        if response.content_type != "application/json":
            text = await response.text()
            # NestJS serializes a `null` return as an empty body, not JSON
            # `null`. Single-item reads answer `null` for "absent", so an
            # empty body must decode to None or callers cannot tell
            # "absent" from a malformed payload.
            return text if text else None
        return await response.json()

    @staticmethod
    async def _errorBody(response: aiohttp.ClientResponse) -> Any:
        try:
            return await response.json()
        except (aiohttp.ContentTypeError, ValueError):
            return None

    @staticmethod
    async def _errorDetail(response: aiohttp.ClientResponse) -> str:
        body = await ProcessingClient._errorBody(response)
        if body is None:
            return (await response.text())[:200]
        if isinstance(body, Mapping):
            return str(body.get("message") or body)[:200]
        return str(body)[:200]


def build_client(
    settings: Any,
    session: aiohttp.ClientSession | None = None,
) -> ProcessingClient:
    """Builds a client from the application settings.

    ``settings`` is the back-end ``Settings`` instance; only the
    ``PROCESSING_API_URL``, ``INTERNAL_API_TOKEN`` and
    ``INTERNAL_API_TIMEOUT_SECONDS`` attributes are read, so a stub works in
    tests.
    """
    base_url = getattr(settings, "PROCESSING_API_URL", None)
    if not base_url:
        raise ProcessingNotConfiguredError("PROCESSING_API_URL is not configured")
    return ProcessingClient(
        ProcessingClientConfig(
            base_url=str(base_url),
            token=getattr(settings, "INTERNAL_API_TOKEN", None),
            timeout_seconds=float(
                getattr(settings, "INTERNAL_API_TIMEOUT_SECONDS", 10.0)
            ),
        ),
        session=session,
    )


__all__: Sequence[str] = [
    "ProcessingClient",
    "ProcessingClientConfig",
    "ProcessingClientError",
    "ProcessingNotConfiguredError",
    "ProcessingResponseError",
    "ProcessingTimeoutError",
    "ProcessingUnauthorizedError",
    "ProcessingUnavailableError",
    "build_client",
]