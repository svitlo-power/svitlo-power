"""Session middleware for the Admin BFF OIDC flow.

Reads the host-only session cookie, loads the server-side session, and
exposes it on `request.state.session`. CSRF protection is applied to
state-changing requests when `ADMIN_CSRF_ENABLED` is true.
"""

from __future__ import annotations

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.settings import Settings
from shared.features import FeatureFlag, feature_flags

# State-changing HTTP methods that require CSRF validation.
_STATE_CHANGING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

# Paths that are part of the auth flow and must not require a CSRF token
# (the client has no session yet when logging in).
_AUTH_PATH_PREFIXES = (
    "/api/auth/login",
    "/api/auth/oidc",
    "/api/auth/refresh",
    "/api/auth/saveProfile",
    "/api/auth/startPasswordChange",
    "/api/auth/cancelPasswordChange",
    "/api/auth/changePassword",
)


class SessionMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, settings: Settings):
        super().__init__(app)
        self._settings = settings

    async def _get_session_service(self, request: Request):
        injector = getattr(request.app.state, "injector", None)
        if injector is None:
            return None
        from app.services.session import SessionService

        return injector.get(SessionService)

    async def dispatch(self, request: Request, call_next):
        session_service = await self._get_session_service(request)
        session = None
        if session_service is not None:
            session_id = request.cookies.get(self._settings.ADMIN_SESSION_COOKIE_NAME)
            if session_id:
                session = await session_service.get(session_id)
        request.state.session = session

        # CSRF protection for state-changing requests.
        # Only enforced when there is an authenticated session; unauthenticated
        # requests fail at the JWT layer anyway, so CSRF is irrelevant there.
        if (
            self._settings.ADMIN_CSRF_ENABLED
            and request.method in _STATE_CHANGING_METHODS
            and feature_flags.is_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED)
            and not request.url.path.startswith(_AUTH_PATH_PREFIXES)
        ):
            session = request.state.session
            if session and session.csrf_token:
                csrf_token = request.headers.get(self._settings.ADMIN_CSRF_TOKEN_NAME)
                if not csrf_token or csrf_token != session.csrf_token:
                    return Response(
                        content='{"detail":"CSRF token missing or invalid"}',
                        status_code=403,
                        media_type="application/json",
                    )

        response = await call_next(request)
        return response
