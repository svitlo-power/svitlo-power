"""Admin UI OIDC BFF endpoints (inline login, session, logout)."""

from __future__ import annotations

import threading
import time

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi_injector import Injected
from pydantic import BaseModel, Field

from app.services.admin_oidc import (
    AdminOidcInvalidStateError,
    AdminOidcNotConfiguredError,
    AdminOidcTokenError,
    AdminOidcUnavailableError,
    build_service,
    verify_csrf_token,
)
from app.settings import Settings
from app.utils import get_client_ip
from shared.features import FeatureFlag, feature_flags

_SESSION_COOKIE_PATH = "/"
_LOGIN_WINDOW_SECONDS = 300
_LOGIN_MAX_FAILURES = 10
_failed_logins: dict[str, list[float]] = {}
_failed_logins_lock = threading.Lock()


def _throttle_keys(username: str, client_ip: str) -> tuple[str, str]:
    return (f"user:{username.strip().lower()}", f"ip:{client_ip or 'unknown'}")


def _is_login_throttled(keys: tuple[str, str]) -> bool:
    cutoff = time.monotonic() - _LOGIN_WINDOW_SECONDS
    with _failed_logins_lock:
        for key in keys:
            attempts = [t for t in _failed_logins.get(key, []) if t > cutoff]
            _failed_logins[key] = attempts
            if len(attempts) >= _LOGIN_MAX_FAILURES:
                return True
    return False


def _record_login_failure(keys: tuple[str, str]) -> None:
    now = time.monotonic()
    with _failed_logins_lock:
        for key in keys:
            _failed_logins.setdefault(key, []).append(now)


def _clear_login_failures(keys: tuple[str, str]) -> None:
    with _failed_logins_lock:
        for key in keys:
            _failed_logins.pop(key, None)


class OidcLoginRequest(BaseModel):
    user_name: str = Field(alias="userName")
    password: str


def _require_enabled() -> None:
    if not feature_flags.is_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED):
        raise HTTPException(status_code=404, detail="Not found")


def _set_session_cookie(
    response: Response, settings: Settings, session_id: str
) -> None:
    response.set_cookie(
        key=settings.ADMIN_UI_SESSION_COOKIE_NAME,
        value=session_id,
        max_age=int(settings.ADMIN_UI_SESSION_TTL_SECONDS),
        path=_SESSION_COOKIE_PATH,
        httponly=True,
        secure=bool(settings.ADMIN_UI_SESSION_COOKIE_SECURE),
        samesite="lax",
    )


def _clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.ADMIN_UI_SESSION_COOKIE_NAME,
        path=_SESSION_COOKIE_PATH,
        httponly=True,
        secure=bool(settings.ADMIN_UI_SESSION_COOKIE_SECURE),
        samesite="lax",
    )


def register(app: FastAPI):
    @app.get("/api/auth/oidc/session")
    async def oidc_session(
        request: Request,
        settings: Settings = Injected(Settings),
    ):
        _require_enabled()
        session_id = request.cookies.get(settings.ADMIN_UI_SESSION_COOKIE_NAME)
        if not session_id:
            return {"authenticated": False}
        service = build_service(settings)
        try:
            session = await service.load_valid_session(session_id)
        except AdminOidcNotConfiguredError as error:
            raise HTTPException(status_code=503, detail=str(error)) from error
        except AdminOidcUnavailableError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        if not session:
            response = JSONResponse({"authenticated": False})
            _clear_session_cookie(response, settings)
            return response
        return {
            "authenticated": True,
            "csrfToken": session.get("csrf_token"),
            "sub": session.get("sub"),
        }

    @app.post("/api/auth/oidc/login")
    async def oidc_password_login(
        request: Request,
        body: OidcLoginRequest,
        settings: Settings = Injected(Settings),
    ):
        _require_enabled()
        client_ip = get_client_ip(request)
        throttle_keys = _throttle_keys(body.user_name, client_ip)
        if _is_login_throttled(throttle_keys):
            raise HTTPException(
                status_code=429,
                detail="Too many login attempts. Try again later.",
                headers={"Retry-After": str(_LOGIN_WINDOW_SECONDS)},
            )
        service = build_service(settings)
        try:
            session_id, _session = await service.authenticate_password(
                body.user_name,
                body.password,
                client_ip=client_ip,
            )
        except AdminOidcTokenError as error:
            _record_login_failure(throttle_keys)
            raise HTTPException(
                status_code=401, detail="Invalid user name or password"
            ) from error
        except AdminOidcInvalidStateError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        except AdminOidcNotConfiguredError as error:
            raise HTTPException(status_code=503, detail=str(error)) from error
        except AdminOidcUnavailableError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        _clear_login_failures(throttle_keys)
        response = JSONResponse({"success": True})
        _set_session_cookie(response, settings, session_id)
        return response

    @app.post("/api/auth/oidc/logout")
    async def oidc_logout(
        request: Request,
        settings: Settings = Injected(Settings),
    ):
        _require_enabled()
        session_id = request.cookies.get(settings.ADMIN_UI_SESSION_COOKIE_NAME)
        service = build_service(settings)
        if session_id:
            session = await service.get_session(session_id)
            if session and not verify_csrf_token(
                session, request.headers.get("x-csrf-token")
            ):
                raise HTTPException(status_code=403, detail="Invalid CSRF token")
            await service.revoke_session(session_id)
        response = JSONResponse({"success": True})
        _clear_session_cookie(response, settings)
        return response
