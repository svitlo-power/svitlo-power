"""Typed client for Identity's private service-to-service API."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

import aiohttp

logger = logging.getLogger(__name__)


class IdentityClientError(RuntimeError):
    """Base class for failures talking to Identity."""


class IdentityNotConfiguredError(IdentityClientError):
    """The Identity URL or shared internal token is missing."""


class IdentityTimeoutError(IdentityClientError):
    """Identity did not answer within the configured timeout."""


class IdentityTransportError(IdentityClientError):
    """A network failure occurred while calling Identity."""


class IdentityResponseError(IdentityClientError):
    """Identity returned an unsuccessful status."""

    def __init__(
        self, status: int, detail: str, message: str | None = None
    ) -> None:
        super().__init__(message or f"Identity returned {status}: {detail}")
        self.status = status
        self.detail = detail


@dataclass(frozen=True)
class IdentityClientConfig:
    base_url: str
    token: str | None
    timeout_seconds: float = 10.0


class IdentityClient:
    """Small async HTTP client with bounded requests and no automatic retries."""

    def __init__(
        self,
        config: IdentityClientConfig,
        session: aiohttp.ClientSession | None = None,
    ) -> None:
        self._config = config
        self._session = session
        self._owns_session = session is None

    async def close(self) -> None:
        if self._owns_session and self._session is not None:
            await self._session.close()
            self._session = None

    async def get(self, path: str) -> Any:
        return await self._request("GET", path)

    async def post(self, path: str, payload: Mapping[str, Any]) -> Any:
        return await self._request("POST", path, json=payload)

    async def put(self, path: str, payload: Mapping[str, Any]) -> Any:
        return await self._request("PUT", path, json=payload)

    async def delete(self, path: str) -> Any:
        return await self._request("DELETE", path)

    async def _request(
        self,
        method: str,
        path: str,
        json: Mapping[str, Any] | None = None,
    ) -> Any:
        if not self._config.base_url.strip() or not (self._config.token or "").strip():
            raise IdentityNotConfiguredError(
                "IDENTITY_API_URL or INTERNAL_API_TOKEN is not configured"
            )

        session = self._session
        if session is None or session.closed:
            session = aiohttp.ClientSession()
            self._session = session
            self._owns_session = True

        url = f"{self._config.base_url.rstrip('/')}/{path.lstrip('/')}"
        try:
            async with asyncio.timeout(self._config.timeout_seconds):
                async with session.request(
                    method,
                    url,
                    json=json,
                    headers={"Authorization": f"Bearer {self._config.token}"},
                ) as response:
                    return await self._decode(response)
        except asyncio.TimeoutError as error:
            logger.warning("Identity %s %s timed out", method, path)
            raise IdentityTimeoutError(
                f"Identity {method} {path} timed out"
            ) from error
        except aiohttp.ClientError as error:
            logger.warning("Identity %s %s failed: %s", method, path, error)
            raise IdentityTransportError(
                f"Identity {method} {path} failed"
            ) from error

    async def _decode(self, response: aiohttp.ClientResponse) -> Any:
        if response.status >= 400:
            body = await self._error_body(response)
            if isinstance(body, Mapping):
                detail = str(body.get("message") or body)[:200]
            else:
                detail = (await response.text())[:200]
            raise IdentityResponseError(response.status, detail)

        if response.status == 204:
            return None
        if response.content_type != "application/json":
            text = await response.text()
            return text if text else None
        try:
            return await response.json()
        except (aiohttp.ContentTypeError, ValueError) as error:
            raise IdentityClientError(
                f"Identity {response.status} response contained invalid JSON"
            ) from error

    @staticmethod
    async def _error_body(response: aiohttp.ClientResponse) -> Any:
        try:
            return await response.json()
        except (aiohttp.ContentTypeError, ValueError):
            return None


def build_client(settings: Any) -> IdentityClient:
    base_url = getattr(settings, "IDENTITY_API_URL", None)
    if not base_url:
        raise IdentityNotConfiguredError("IDENTITY_API_URL is not configured")
    return IdentityClient(
        IdentityClientConfig(
            base_url=str(base_url),
            token=getattr(settings, "INTERNAL_API_TOKEN", None),
            timeout_seconds=float(
                getattr(settings, "INTERNAL_API_TIMEOUT_SECONDS", 10.0)
            ),
        )
    )


__all__: Sequence[str] = [
    "IdentityClient",
    "IdentityClientConfig",
    "IdentityClientError",
    "IdentityNotConfiguredError",
    "IdentityResponseError",
    "IdentityTimeoutError",
    "IdentityTransportError",
    "build_client",
]
