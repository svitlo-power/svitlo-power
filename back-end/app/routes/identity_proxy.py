"""Browser-facing relay for the Identity OIDC endpoints.

Identity stays on the private service network and is never exposed directly.
Only the authorization/login interaction endpoints are relayed through the
admin host/BFF; internal user APIs and token endpoints remain server-to-server.
"""

from __future__ import annotations

import logging
import re
from urllib.parse import quote, urlsplit

import aiohttp
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse, Response
from fastapi_injector import Injected

from app.settings import Settings
from shared.features import FeatureFlag, feature_flags

logger = logging.getLogger(__name__)

_ALLOWED_PREFIXES = ("auth", "interaction", "session")
_HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "content-encoding",
    "content-length",
    "date",
    "server",
}
_FORWARD_REQUEST_HEADERS = {
    "accept",
    "accept-language",
    "content-type",
    "cookie",
    "origin",
    "referer",
    "user-agent",
}


def _upstream_path(path: str) -> str:
    # Identity is configured with a root issuer; the BFF owns the public
    # /api/identity proxy prefix and forwards to the internal root paths.
    return f"/{path}"


def _rewrite_location(location: str, settings: Settings) -> str:
    admin_base = settings.ADMIN_UI_BASE_URL.rstrip("/")
    public_prefix = f"{admin_base}/api/identity"
    if location.startswith(admin_base):
        rest = location[len(admin_base):]
        if rest.startswith("/api/"):
            return location
        return f"{public_prefix}{rest}"
    if location.startswith("/") and not location.startswith("/api/"):
        return f"/api/identity{location}"
    return location


def _rewrite_set_cookie(value: str) -> str:
    def replace_path(match: re.Match[str]) -> str:
        path = match.group(2)
        if path == "/" or path.startswith("/api/identity"):
            return match.group(0)
        return f"{match.group(1)}/api/identity{path}"

    return re.sub(
        r"(?i)(;\s*Path=)([^;]+)", replace_path, value, count=1
    )


def _response_headers(
    upstream: aiohttp.ClientResponse, settings: Settings
) -> list[tuple[bytes, bytes]]:
    headers: list[tuple[bytes, bytes]] = []
    for name, value in upstream.raw_headers:
        lowered = name.decode("latin-1").lower()
        if lowered in _HOP_BY_HOP_HEADERS:
            continue
        if lowered == "location":
            value = _rewrite_location(value.decode("latin-1"), settings).encode(
                "latin-1"
            )
        elif lowered == "set-cookie":
            value = _rewrite_set_cookie(value.decode("latin-1")).encode(
                "latin-1"
            )
        headers.append((name, value))
    return headers


def register(app: FastAPI):
    @app.api_route(
        "/api/identity/{path:path}",
        methods=["GET", "POST"],
        include_in_schema=False,
    )
    async def proxy_identity(
        path: str,
        request: Request,
        settings: Settings = Injected(Settings),
    ) -> Response:
        if not feature_flags.is_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED):
            raise HTTPException(status_code=404, detail="Not found")

        first_segment = path.split("/", 1)[0]
        if first_segment not in _ALLOWED_PREFIXES:
            raise HTTPException(status_code=404, detail="Not found")

        # Identity has no login UI. Its interaction URL is owned by the Admin
        # UI; credentials are posted back through the BFF relay below.
        if request.method == "GET" and path.startswith("interaction/"):
            parts = path.split("/")
            if len(parts) == 2 and parts[1]:
                interaction_uid = quote(parts[1], safe="")
                return RedirectResponse(
                    url=f"/login?oidcInteraction={interaction_uid}",
                    status_code=302,
                )

        base_url = (settings.IDENTITY_API_URL or "").strip().rstrip("/")
        if not base_url:
            raise HTTPException(
                status_code=503, detail="Identity Service is not configured"
            )

        upstream_url = f"{base_url}{_upstream_path(path)}"
        if request.url.query:
            upstream_url = f"{upstream_url}?{request.url.query}"

        headers = {
            name: value
            for name, value in request.headers.items()
            if name.lower() in _FORWARD_REQUEST_HEADERS
        }
        forwarded_for = request.headers.get("x-forwarded-for")
        client_host = request.client.host if request.client else None
        headers["x-forwarded-for"] = (
            f"{forwarded_for}, {client_host}" if forwarded_for and client_host
            else forwarded_for or client_host or ""
        )
        admin_url = urlsplit(settings.ADMIN_UI_BASE_URL)
        headers["x-forwarded-proto"] = (
            admin_url.scheme
            or request.headers.get("x-forwarded-proto", request.url.scheme)
        )
        headers["x-forwarded-host"] = admin_url.netloc or request.headers.get(
            "x-forwarded-host", request.headers.get("host", "")
        )
        body = await request.body()

        timeout = aiohttp.ClientTimeout(
            total=float(settings.INTERNAL_API_TIMEOUT_SECONDS)
        )
        try:
            async with aiohttp.ClientSession(timeout=timeout) as session:
                async with session.request(
                    request.method,
                    upstream_url,
                    headers=headers,
                    data=body or None,
                    allow_redirects=False,
                ) as upstream:
                    content = await upstream.read()
                    raw_headers = _response_headers(upstream, settings)
                    status_code = upstream.status
        except aiohttp.ClientError as error:
            logger.warning("Identity relay %s failed: %s", path, error)
            raise HTTPException(
                status_code=502, detail="Identity Service is unavailable"
            ) from error
        except TimeoutError as error:
            logger.warning("Identity relay %s timed out", path)
            raise HTTPException(
                status_code=502, detail="Identity Service timed out"
            ) from error

        response = Response(content=content, status_code=status_code)
        response.raw_headers = raw_headers
        if not any(name.lower() == b"content-length" for name, _ in raw_headers):
            response.raw_headers.append(
                (b"content-length", str(len(content)).encode("latin-1"))
            )
        return response
