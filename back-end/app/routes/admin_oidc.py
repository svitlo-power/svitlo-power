"""Admin UI OIDC BFF endpoints (login, callback, session, logout)."""

from __future__ import annotations

import logging
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi_injector import Injected
from pydantic import BaseModel, Field

from app.services.admin_oidc import (
    AdminOidcInvalidStateError,
    AdminOidcNotConfiguredError,
    AdminOidcService,
    AdminOidcTokenError,
    AdminOidcUnavailableError,
    build_service,
    verify_csrf_token,
)
from app.settings import Settings
from shared.features import FeatureFlag, feature_flags

logger = logging.getLogger(__name__)

_SESSION_COOKIE_PATH = "/"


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


def _login_redirect(error: str) -> str:
    return f"/login?oidcError={quote(error, safe='')}"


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
        body: OidcLoginRequest,
        settings: Settings = Injected(Settings),
    ):
        _require_enabled()
        service = build_service(settings)
        try:
            session_id, _session = await service.authenticate_password(
                body.user_name, body.password
            )
        except AdminOidcTokenError as error:
            raise HTTPException(
                status_code=401, detail="Invalid user name or password"
            ) from error
        except AdminOidcInvalidStateError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        except AdminOidcNotConfiguredError as error:
            raise HTTPException(status_code=503, detail=str(error)) from error
        except AdminOidcUnavailableError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        response = JSONResponse({"success": True})
        _set_session_cookie(response, settings, session_id)
        return response

    @app.get("/api/auth/oidc/login")
    async def oidc_login(
        request: Request,
        settings: Settings = Injected(Settings),
    ):
        _require_enabled()
        service = build_service(settings)
        try:
            redirect_url = await service.build_authorization_redirect(
                request.query_params.get("returnUrl")
            )
        except AdminOidcNotConfiguredError as error:
            raise HTTPException(status_code=503, detail=str(error)) from error
        return RedirectResponse(url=redirect_url, status_code=302)

    @app.get("/api/auth/oidc/callback")
    async def oidc_callback(
        request: Request,
        settings: Settings = Injected(Settings),
    ):
        _require_enabled()
        error = request.query_params.get("error")
        if error:
            return RedirectResponse(
                url=_login_redirect(error), status_code=302
            )
        code = request.query_params.get("code")
        state = request.query_params.get("state")
        if not code or not state:
            raise HTTPException(status_code=400, detail="Invalid OIDC callback")

        service = build_service(settings)
        try:
            session_id, _session, return_url = await service.complete_authorization(
                code, state
            )
        except AdminOidcInvalidStateError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        except AdminOidcTokenError as error:
            logger.warning("Admin OIDC token exchange rejected: %s", error)
            return RedirectResponse(
                url=_login_redirect("authentication_failed"), status_code=302
            )
        except AdminOidcNotConfiguredError as error:
            raise HTTPException(status_code=503, detail=str(error)) from error
        except AdminOidcUnavailableError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error

        response = RedirectResponse(url=return_url or "/", status_code=302)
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
        end_session_url = None
        if service.is_configured:
            end_session_url = service.end_session_url()
        if session_id:
            session = await service.get_session(session_id)
            if session and not verify_csrf_token(
                session, request.headers.get("x-csrf-token")
            ):
                raise HTTPException(status_code=403, detail="Invalid CSRF token")
            await service.revoke_session(session_id)
        response = JSONResponse(
            {"success": True, "endSessionUrl": end_session_url}
        )
        _clear_session_cookie(response, settings)
        return response
