"""OIDC Authorization Code + PKCE routes for the Admin BFF.

The back-end acts as a confidential OIDC client to Identity. It initiates
Authorization Code + PKCE, owns the state/nonce/verifier, receives the
callback, and exchanges the code with Identity over the private service
network. Tokens are stored server-side in the BFF session; the SPA never
receives OAuth tokens.

All routes are gated behind `ADMIN_UI_OIDC_ENABLED`. When disabled, the
existing legacy login flow is used unchanged.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
import time
from typing import Any

import aiohttp
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse, StreamingResponse
from fastapi_injector import Injected

from app.clients.identity import build_client
from app.services.session import SessionData, SessionService
from app.settings import Settings
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag, feature_flags

router = APIRouter(prefix="/api/auth/oidc")

# In-memory store for PKCE challenge/state binding (short-lived).
# In production this should be Redis-backed; kept in-memory for simplicity
# since the authorization code flow completes within seconds.
_pkce_store: dict[str, dict[str, Any]] = {}

# Identity paths that must be proxied through the BFF so the browser never
# talks to Identity directly.
_IDENTITY_PROXY_PATHS = ("/auth", "/interaction")


def _require_oidc_enabled(settings: Settings = Injected(Settings)) -> None:
    if not feature_flags.is_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="OIDC is not enabled",
        )


def _pkce_pair() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode()
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .rstrip(b"=")
        .decode()
    )
    return verifier, challenge


async def _proxy_identity(
    request: Request,
    settings: Settings,
    path: str,
):
    """Proxy a browser-facing Identity request through the BFF.

    Identity is kept off public host ports; the BFF mediates the
    browser-facing authorization/login interaction.
    """
    client = build_client(settings)
    try:
        # Forward query string and body.
        query = str(request.url.query)
        url = f"{settings.IDENTITY_API_URL.rstrip('/')}/{path.lstrip('/')}"
        if query:
            url = f"{url}?{query}"

        body = await request.body()
        headers = {k: v for k, v in request.headers.items() if k.lower() != "host"}

        async with aiohttp.ClientSession() as http_session:
            async with http_session.request(
                request.method,
                url,
                data=body if body else None,
                headers=headers,
                timeout=aiohttp.ClientTimeout(total=settings.INTERNAL_API_TIMEOUT_SECONDS),
                allow_redirects=False,
            ) as resp:
                response_headers = {}
                for key, value in resp.headers.items():
                    if key.lower() in ("content-length", "transfer-encoding", "connection"):
                        continue
                    response_headers[key] = value

                # Rewrite Location headers to go through the BFF proxy.
                location = resp.headers.get("location")
                if location and settings.IDENTITY_API_URL in location:
                    location = location.replace(
                        settings.IDENTITY_API_URL.rstrip("/"),
                        f"{settings.ADMIN_UI_ORIGIN.rstrip('/')}/api/auth/oidc/proxy",
                    )
                    response_headers["location"] = location

                content = await resp.read()
                return StreamingResponse(
                    iter([content]),
                    status_code=resp.status,
                    headers=response_headers,
                    media_type=resp.headers.get("content-type"),
                )
    finally:
        await client.close()


@router.get("/authorize")
async def authorize(
    request: Request,
    settings: Settings = Injected(Settings),
    session_service: SessionService = Injected(SessionService),
):
    """Initiate Authorization Code + PKCE flow to Identity.

    The browser is redirected to a BFF-proxied Identity authorization
    endpoint so Identity is never contacted directly from the browser.
    """
    _require_oidc_enabled(settings)

    session_id = request.cookies.get(settings.ADMIN_SESSION_COOKIE_NAME)
    session = None
    if session_id:
        session = await session_service.get(session_id)
    if session and session.access_token:
        return RedirectResponse(url="/")

    verifier, challenge = _pkce_pair()
    state = secrets.token_urlsafe(24)
    nonce = secrets.token_urlsafe(24)

    _pkce_store[state] = {
        "verifier": verifier,
        "nonce": nonce,
        "created_at": time.time(),
    }

    # Build the proxied authorize URL on the admin host.
    params = {
        "client_id": settings.IDENTITY_ADMIN_BFF_CLIENT_ID,
        "redirect_uri": settings.ADMIN_UI_OIDC_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid profile email offline_access",
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": state,
        "nonce": nonce,
    }
    query = "&".join(f"{k}={v}" for k, v in params.items())
    proxy_url = (
        f"{settings.ADMIN_UI_ORIGIN.rstrip('/')}/api/auth/oidc/proxy/auth?{query}"
    )

    response = RedirectResponse(url=proxy_url)
    response.set_cookie(
        "oidc_pkce_state",
        state,
        httponly=True,
        secure=settings.ADMIN_SESSION_COOKIE_SECURE,
        samesite=settings.ADMIN_SESSION_COOKIE_SAMESITE,
        path="/",
        max_age=600,
    )
    response.set_cookie(
        "oidc_pkce_verifier",
        verifier,
        httponly=True,
        secure=settings.ADMIN_SESSION_COOKIE_SECURE,
        samesite=settings.ADMIN_SESSION_COOKIE_SAMESITE,
        path="/",
        max_age=600,
    )
    return response


@router.api_route("/proxy/{path:path}", methods=["GET", "POST"])
async def proxy_identity(
    request: Request,
    path: str,
    settings: Settings = Injected(Settings),
):
    """Proxy Identity OIDC endpoints through the BFF.

    Only `/auth` and `/interaction/*` are allowed — Identity's internal
    user API, token exchange, JWKS, etc. remain server-to-server only.
    """
    _require_oidc_enabled(settings)

    # Only allow browser-facing OIDC endpoints through the proxy.
    if not any(path.startswith(p) for p in _IDENTITY_PROXY_PATHS):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Not found",
        )

    return await _proxy_identity(request, settings, path)


@router.get("/callback")
async def callback(
    request: Request,
    settings: Settings = Injected(Settings),
    session_service: SessionService = Injected(SessionService),
):
    """Handle the OIDC authorization callback from Identity."""
    _require_oidc_enabled(settings)

    error = request.query_params.get("error")
    if error:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"OIDC authorization failed: {request.query_params.get('error_description', error)}",
        )

    code = request.query_params.get("code")
    state = request.query_params.get("state")
    if not code or not state:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Missing authorization code or state",
        )

    # Verify state against the cookie.
    cookie_state = request.cookies.get("oidc_pkce_state")
    if not cookie_state or cookie_state != state:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid state parameter",
        )

    pkce_data = _pkce_store.pop(state, None)
    if not pkce_data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="State expired or already used",
        )

    verifier = pkce_data["verifier"]

    # Exchange the authorization code for tokens with Identity.
    token_url = f"{settings.IDENTITY_API_URL.rstrip('/')}/token"
    form = {
        "grant_type": "authorization_code",
        "client_id": settings.IDENTITY_ADMIN_BFF_CLIENT_ID,
        "client_secret": settings.IDENTITY_ADMIN_BFF_CLIENT_SECRET or "",
        "code": code,
        "redirect_uri": settings.ADMIN_UI_OIDC_REDIRECT_URI,
        "code_verifier": verifier,
    }

    async with aiohttp.ClientSession() as http_session:
        async with http_session.post(
            token_url,
            data=form,
            timeout=aiohttp.ClientTimeout(total=settings.INTERNAL_API_TIMEOUT_SECONDS),
        ) as resp:
            if resp.status >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="Token exchange failed",
                )
            tokens = await resp.json()

    access_token = tokens.get("access_token")
    refresh_token = tokens.get("refresh_token")
    if not access_token:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="No access token in token response",
        )

    # Create or update the server-side session.
    session_id = request.cookies.get(settings.ADMIN_SESSION_COOKIE_NAME)
    session = None
    if session_id:
        session = await session_service.get(session_id)

    if session is None:
        session = SessionData()

    session.access_token = access_token
    session.refresh_token = refresh_token
    session.user_name = tokens.get("user_name")
    session.user_id = tokens.get("user_id")

    if session_id:
        await session_service.update(session_id, session)
    else:
        session_id = await session_service.create(session)

    # Clear PKCE cookies.
    response = RedirectResponse(url="/")
    response.delete_cookie("oidc_pkce_state", path="/")
    response.delete_cookie("oidc_pkce_verifier", path="/")
    response.set_cookie(
        settings.ADMIN_SESSION_COOKIE_NAME,
        session_id,
        httponly=settings.ADMIN_SESSION_COOKIE_HTTPONLY,
        secure=settings.ADMIN_SESSION_COOKIE_SECURE,
        samesite=settings.ADMIN_SESSION_COOKIE_SAMESITE,
        path="/",
        max_age=settings.ADMIN_SESSION_TTL_SECONDS,
    )
    return response


@router.post("/refresh")
async def refresh(
    request: Request,
    settings: Settings = Injected(Settings),
    session_service: SessionService = Injected(SessionService),
):
    """Refresh the access token using the refresh token stored in the session."""
    _require_oidc_enabled(settings)

    session_id = request.cookies.get(settings.ADMIN_SESSION_COOKIE_NAME)
    session = None
    if session_id:
        session = await session_service.get(session_id)

    if not session or not session.refresh_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No refresh token available",
        )

    token_url = f"{settings.IDENTITY_API_URL.rstrip('/')}/token"
    form = {
        "grant_type": "refresh_token",
        "client_id": settings.IDENTITY_ADMIN_BFF_CLIENT_ID,
        "client_secret": settings.IDENTITY_ADMIN_BFF_CLIENT_SECRET or "",
        "refresh_token": session.refresh_token,
    }

    async with aiohttp.ClientSession() as http_session:
        async with http_session.post(
            token_url,
            data=form,
            timeout=aiohttp.ClientTimeout(total=settings.INTERNAL_API_TIMEOUT_SECONDS),
        ) as resp:
            if resp.status >= 400:
                # Refresh failed; invalidate the session.
                await session_service.delete(session_id or "")
                response = RedirectResponse(url="/login")
                response.delete_cookie(settings.ADMIN_SESSION_COOKIE_NAME, path="/")
                return response
            tokens = await resp.json()

    access_token = tokens.get("access_token")
    new_refresh_token = tokens.get("refresh_token", session.refresh_token)
    if not access_token:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="No access token in refresh response",
        )

    session.access_token = access_token
    session.refresh_token = new_refresh_token
    await session_service.update(session_id or "", session)

    response = RedirectResponse(url="/")
    response.set_cookie(
        settings.ADMIN_SESSION_COOKIE_NAME,
        session_id or "",
        httponly=settings.ADMIN_SESSION_COOKIE_HTTPONLY,
        secure=settings.ADMIN_SESSION_COOKIE_SECURE,
        samesite=settings.ADMIN_SESSION_COOKIE_SAMESITE,
        path="/",
        max_age=settings.ADMIN_SESSION_TTL_SECONDS,
    )
    return response


@router.post("/logout")
async def logout(
    request: Request,
    settings: Settings = Injected(Settings),
    session_service: SessionService = Injected(SessionService),
):
    """Revoke tokens and invalidate the session."""
    _require_oidc_enabled(settings)

    session_id = request.cookies.get(settings.ADMIN_SESSION_COOKIE_NAME)
    session = None
    if session_id:
        session = await session_service.get(session_id)

    # Revoke the refresh token with Identity if we have one.
    if session and session.refresh_token:
        revoke_url = f"{settings.IDENTITY_API_URL.rstrip('/')}/revoke"
        form = {
            "token": session.refresh_token,
            "token_type_hint": "refresh_token",
            "client_id": settings.IDENTITY_ADMIN_BFF_CLIENT_ID,
            "client_secret": settings.IDENTITY_ADMIN_BFF_CLIENT_SECRET or "",
        }
        try:
            async with aiohttp.ClientSession() as http_session:
                async with http_session.post(
                    revoke_url,
                    data=form,
                    timeout=aiohttp.ClientTimeout(
                        total=settings.INTERNAL_API_TIMEOUT_SECONDS
                    ),
                ) as resp:
                    pass  # Best-effort revocation
        except Exception:
            pass

    # Invalidate the session server-side.
    if session_id:
        await session_service.delete(session_id)

    response = RedirectResponse(url="/login")
    response.delete_cookie(settings.ADMIN_SESSION_COOKIE_NAME, path="/")
    response.delete_cookie("oidc_pkce_state", path="/")
    response.delete_cookie("oidc_pkce_verifier", path="/")
    return response


@router.get("/session")
async def session_status(
    request: Request,
    settings: Settings = Injected(Settings),
    session_service: SessionService = Injected(SessionService),
):
    """Return whether the user has an active session."""
    _require_oidc_enabled(settings)

    session_id = request.cookies.get(settings.ADMIN_SESSION_COOKIE_NAME)
    if not session_id:
        return {"authenticated": False}

    session = await session_service.get(session_id)
    if not session or not session.access_token:
        return {"authenticated": False}

    return {
        "authenticated": True,
        "userName": session.user_name,
        "userId": session.user_id,
    }


@router.get("/csrf-token")
async def csrf_token(
    request: Request,
    settings: Settings = Injected(Settings),
    session_service: SessionService = Injected(SessionService),
):
    """Return a CSRF token for the current session."""
    _require_oidc_enabled(settings)

    session_id = request.cookies.get(settings.ADMIN_SESSION_COOKIE_NAME)
    session = None
    if session_id:
        session = await session_service.get(session_id)

    if not session or not session.access_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No active session",
        )

    token = secrets.token_urlsafe(24)
    # Store the CSRF token in the session for validation.
    session.csrf_token = token
    await session_service.update(session_id or "", session)

    response = RedirectResponse(url="/")
    response.set_cookie(
        settings.ADMIN_SESSION_COOKIE_NAME,
        session_id or "",
        httponly=settings.ADMIN_SESSION_COOKIE_HTTPONLY,
        secure=settings.ADMIN_SESSION_COOKIE_SECURE,
        samesite=settings.ADMIN_SESSION_COOKIE_SAMESITE,
        path="/",
        max_age=settings.ADMIN_SESSION_TTL_SECONDS,
    )
    return {"csrfToken": token}


def register(app):
    """Register OIDC routes on the FastAPI app."""
    app.include_router(router)
