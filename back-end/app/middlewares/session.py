"""Session middleware for the Admin BFF OIDC flow.

Reads the host-only session cookie, loads the server-side session, and
exposes it on `request.state.session`. CSRF protection is applied to
state-changing requests when `ADMIN_CSRF_ENABLED` is true.
"""

from __future__ import annotations

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.services.session import SessionService
from app.settings import Settings

# State-changing HTTP methods that require CSRF validation.
_STATE_CHANGING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


class SessionMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, settings: Settings, session_service: SessionService):
        super().__init__(app)
        self._settings = settings
        self._session_service = session_service

    async def dispatch(self, request: Request, call_next):
        session_id = request.cookies.get(self._settings.ADMIN_SESSION_COOKIE_NAME)
        session = None
        if session_id:
            session = await self._session_service.get(session_id)
        request.state.session = session

        # CSRF protection for state-changing requests.
        if (
            self._settings.ADMIN_CSRF_ENABLED
            and request.method in _STATE_CHANGING_METHODS
            and self._settings.ADMIN_UI_OIDC_ENABLED
        ):
            csrf_token = request.headers.get(self._settings.ADMIN_CSRF_TOKEN_NAME)
            session = request.state.session
            if not session or not session.csrf_token or csrf_token != session.csrf_token:
                return Response(
                    content='{"detail":"CSRF token missing or invalid"}',
                    status_code=403,
                    media_type="application/json",
                )

        response = await call_next(request)
        return response
