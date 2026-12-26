"""BFF-side Authorization Code + PKCE client for the Admin UI."""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import secrets
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qs, quote, urlencode, urlsplit

import aiohttp
import jwt

from app.services.admin_oidc.session_store import AdminOidcStore, build_store
from app.settings import Settings

logger = logging.getLogger(__name__)

SESSION_KEY_PREFIX = "admin_oidc:session:"
STATE_KEY_PREFIX = "admin_oidc:state:"
STATE_TTL_SECONDS = 600
REFRESH_LEEWAY_SECONDS = 30.0


class AdminOidcError(RuntimeError):
    """Base class for BFF OIDC failures."""


class AdminOidcNotConfiguredError(AdminOidcError):
    """Required Identity/BFF settings are missing."""


class AdminOidcInvalidStateError(AdminOidcError):
    """The callback state is missing, unknown, or already consumed."""


class AdminOidcTokenError(AdminOidcError):
    """Identity rejected the authorization code or refresh token."""


class AdminOidcUnavailableError(AdminOidcError):
    """Identity could not be reached or answered with a server error."""


@dataclass(frozen=True)
class _Tokens:
    access_token: str
    refresh_token: str | None
    id_token: str | None
    expires_at: float
    sub: str | None


def _pkce_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _decode_unverified(token: str) -> dict[str, Any]:
    try:
        return jwt.decode(
            token,
            options={
                "verify_signature": False,
                "verify_exp": False,
                "verify_aud": False,
                "verify_iss": False,
            },
            algorithms=["RS256", "HS256"],
        )
    except jwt.PyJWTError:
        return {}


def verify_csrf_token(session: dict[str, Any], supplied: str | None) -> bool:
    expected = session.get("csrf_token")
    if not isinstance(expected, str) or not expected:
        return False
    if not isinstance(supplied, str) or not supplied:
        return False
    return secrets.compare_digest(expected, supplied)


def _sanitize_return_url(return_url: str | None) -> str:
    if not return_url:
        return "/"
    if not return_url.startswith("/") or return_url.startswith("//"):
        return "/"
    if "\\" in return_url or "\r" in return_url or "\n" in return_url:
        return "/"
    return return_url


class AdminOidcService:
    def __init__(self, settings: Settings, store: AdminOidcStore | None = None) -> None:
        self._settings = settings
        self._store = store or build_store(str(settings.REDIS_URI))

    # -- configuration ----------------------------------------------------

    @property
    def is_configured(self) -> bool:
        return bool(
            (self._settings.IDENTITY_ISSUER or "").strip()
            and (self._settings.IDENTITY_API_URL or "").strip()
            and (self._settings.IDENTITY_ADMIN_BFF_CLIENT_ID or "").strip()
            and (self._settings.IDENTITY_ADMIN_BFF_CLIENT_SECRET or "").strip()
        )

    def _require_configured(self) -> None:
        if not self.is_configured:
            raise AdminOidcNotConfiguredError(
                "Identity OIDC is not configured for the admin BFF"
            )

    @property
    def issuer(self) -> str:
        return (self._settings.IDENTITY_ISSUER or "").strip().rstrip("/")

    @property
    def identity_api_url(self) -> str:
        return (self._settings.IDENTITY_API_URL or "").strip().rstrip("/")

    @property
    def client_id(self) -> str:
        return (self._settings.IDENTITY_ADMIN_BFF_CLIENT_ID or "").strip()

    @property
    def client_secret(self) -> str:
        return (self._settings.IDENTITY_ADMIN_BFF_CLIENT_SECRET or "").strip()

    @property
    def admin_ui_base_url(self) -> str:
        return self._settings.ADMIN_UI_BASE_URL.rstrip("/")

    @property
    def public_identity_url(self) -> str:
        return f"{self.admin_ui_base_url}/api/identity"

    @property
    def callback_url(self) -> str:
        return f"{self.admin_ui_base_url}/api/auth/oidc/callback"

    def end_session_url(self) -> str:
        params = urlencode(
            {
                "client_id": self.client_id,
                "post_logout_redirect_uri": f"{self.admin_ui_base_url}/login",
            }
        )
        return f"{self.public_identity_url}/session/end?{params}"

    # -- authorization code flow -----------------------------------------

    async def build_authorization_redirect(self, return_url: str | None) -> str:
        self._require_configured()
        state = secrets.token_urlsafe(32)
        nonce = secrets.token_urlsafe(32)
        code_verifier = secrets.token_urlsafe(64)
        record = {
            "nonce": nonce,
            "code_verifier": code_verifier,
            "return_url": _sanitize_return_url(return_url),
        }
        await self._store.set(
            f"{STATE_KEY_PREFIX}{state}",
            json.dumps(record),
            STATE_TTL_SECONDS,
        )
        params = urlencode(
            {
                "response_type": "code",
                "client_id": self.client_id,
                "redirect_uri": self.callback_url,
                "scope": self._settings.ADMIN_UI_OIDC_SCOPE,
                "state": state,
                "nonce": nonce,
                "code_challenge": _pkce_challenge(code_verifier),
                "code_challenge_method": "S256",
            }
        )
        return f"{self.public_identity_url}/auth?{params}"

    async def complete_authorization(
        self, code: str, state: str
    ) -> tuple[str, dict[str, Any], str]:
        self._require_configured()
        state_key = f"{STATE_KEY_PREFIX}{state}"
        raw_state = await self._store.get(state_key)
        await self._store.delete(state_key)
        if not raw_state:
            raise AdminOidcInvalidStateError("Invalid or expired OIDC state")
        try:
            state_record = json.loads(raw_state)
        except ValueError as error:
            raise AdminOidcInvalidStateError("Invalid OIDC state") from error

        tokens = await self._token_request(
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self.callback_url,
                "code_verifier": str(state_record.get("code_verifier") or ""),
            }
        )
        now = time.time()
        session = {
            "access_token": tokens.access_token,
            "refresh_token": tokens.refresh_token,
            "id_token": tokens.id_token,
            "expires_at": tokens.expires_at,
            "sub": tokens.sub,
            "csrf_token": secrets.token_urlsafe(32),
            "created_at": now,
        }
        session_id = secrets.token_urlsafe(32)
        await self._store_session(session_id, session)
        return (
            session_id,
            session,
            _sanitize_return_url(state_record.get("return_url")),
        )

    async def authenticate_password(
        self, username: str, password: str
    ) -> tuple[str, dict[str, Any]]:
        """Run the OIDC code flow server-side for an inline Admin UI login.

        The browser never leaves the Admin UI and never sees Identity's
        interaction page; Identity's own cookies stay in this short-lived
        server-side HTTP session.
        """
        self._require_configured()
        state = secrets.token_urlsafe(32)
        nonce = secrets.token_urlsafe(32)
        code_verifier = secrets.token_urlsafe(64)
        params = urlencode(
            {
                "response_type": "code",
                "client_id": self.client_id,
                "redirect_uri": self.callback_url,
                "scope": self._settings.ADMIN_UI_OIDC_SCOPE,
                "state": state,
                "nonce": nonce,
                "code_challenge": _pkce_challenge(code_verifier),
                "code_challenge_method": "S256",
            }
        )
        auth_url = f"{self.identity_api_url}/auth?{params}"
        timeout = aiohttp.ClientTimeout(
            total=float(self._settings.INTERNAL_API_TIMEOUT_SECONDS)
        )
        callback_path = urlsplit(self.callback_url).path

        try:
            async with aiohttp.ClientSession(timeout=timeout) as http:
                cookies: dict[str, str] = {}

                def remember_cookies(response: aiohttp.ClientResponse) -> None:
                    for name, morsel in response.cookies.items():
                        cookies[name] = morsel.value

                def cookie_headers() -> dict[str, str]:
                    if not cookies:
                        return {}
                    return {
                        "Cookie": "; ".join(
                            f"{name}={value}"
                            for name, value in cookies.items()
                        )
                    }

                auth_response = await http.get(auth_url, allow_redirects=False)
                remember_cookies(auth_response)
                if auth_response.status not in (302, 303):
                    raise AdminOidcUnavailableError(
                        "Identity authorization endpoint failed"
                    )
                interaction_location = auth_response.headers.get("Location", "")
                interaction_parts = [
                    part
                    for part in urlsplit(interaction_location).path.split("/")
                    if part
                ]
                if (
                    "interaction" not in interaction_parts
                    or not interaction_parts
                ):
                    raise AdminOidcUnavailableError(
                        "Identity did not return an interaction"
                    )
                uid = interaction_parts[-1]
                login_response = await http.post(
                    f"{self.identity_api_url}/interaction/"
                    f"{quote(uid, safe='')}/login",
                    data={"username": username, "password": password},
                    headers=cookie_headers(),
                    allow_redirects=False,
                )
                remember_cookies(login_response)
                if login_response.status not in (302, 303):
                    raise AdminOidcTokenError("invalid_credentials")
                next_location = login_response.headers.get("Location", "")
                if "oidcError=" in next_location:
                    raise AdminOidcTokenError("invalid_credentials")

                code: str | None = None
                for _ in range(8):
                    parsed = urlsplit(next_location)
                    if parsed.path == callback_path:
                        query = parse_qs(parsed.query)
                        if "error" in query:
                            raise AdminOidcTokenError(
                                query["error"][0] or "authorization_failed"
                            )
                        if query.get("state", [None])[0] != state:
                            raise AdminOidcInvalidStateError(
                                "Invalid OIDC state"
                            )
                        code = query.get("code", [None])[0]
                        if not code:
                            raise AdminOidcTokenError(
                                "Missing authorization code"
                            )
                        break
                    target_path = parsed.path
                    if target_path.startswith("/api/identity/"):
                        target_path = target_path[len("/api/identity"):]
                    target = f"{self.identity_api_url}{target_path}"
                    if parsed.query:
                        target = f"{target}?{parsed.query}"
                    follow = await http.get(
                        target,
                        headers=cookie_headers(),
                        allow_redirects=False,
                    )
                    remember_cookies(follow)
                    if follow.status not in (302, 303):
                        raise AdminOidcUnavailableError(
                            "Identity authorization flow failed"
                        )
                    next_location = follow.headers.get("Location", "")
                if not code:
                    raise AdminOidcUnavailableError(
                        "Identity authorization flow did not complete"
                    )
        except (aiohttp.ClientError, TimeoutError) as error:
            raise AdminOidcUnavailableError(
                "Identity Service is unavailable"
            ) from error

        tokens = await self._token_request(
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self.callback_url,
                "code_verifier": code_verifier,
            }
        )
        session = {
            "access_token": tokens.access_token,
            "refresh_token": tokens.refresh_token,
            "id_token": tokens.id_token,
            "expires_at": tokens.expires_at,
            "sub": tokens.sub,
            "csrf_token": secrets.token_urlsafe(32),
            "created_at": time.time(),
        }
        session_id = secrets.token_urlsafe(32)
        await self._store_session(session_id, session)
        return session_id, session

    # -- sessions ---------------------------------------------------------

    async def _store_session(
        self, session_id: str, session: dict[str, Any]
    ) -> None:
        await self._store.set(
            f"{SESSION_KEY_PREFIX}{session_id}",
            json.dumps(session),
            int(self._settings.ADMIN_UI_SESSION_TTL_SECONDS),
        )

    async def get_session(self, session_id: str) -> dict[str, Any] | None:
        raw = await self._store.get(f"{SESSION_KEY_PREFIX}{session_id}")
        if not raw:
            return None
        try:
            session = json.loads(raw)
        except ValueError:
            await self.delete_session(session_id)
            return None
        if not isinstance(session, dict) or not session.get("access_token"):
            await self.delete_session(session_id)
            return None
        return session

    async def load_valid_session(
        self, session_id: str
    ) -> dict[str, Any] | None:
        session = await self.get_session(session_id)
        if not session:
            return None
        expires_at = float(session.get("expires_at") or 0)
        if expires_at <= time.time() + REFRESH_LEEWAY_SECONDS:
            session = await self.refresh_session(session_id, session)
        return session

    async def refresh_session(
        self,
        session_id: str,
        session: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        current = session or await self.get_session(session_id)
        if not current:
            return None
        refresh_token = current.get("refresh_token")
        if not isinstance(refresh_token, str) or not refresh_token:
            await self.delete_session(session_id)
            return None
        try:
            tokens = await self._token_request(
                {
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token,
                }
            )
        except AdminOidcTokenError:
            await self.delete_session(session_id)
            return None
        updated = dict(current)
        updated.update(
            {
                "access_token": tokens.access_token,
                # Identity rotates refresh tokens; keep the new one when issued.
                "refresh_token": tokens.refresh_token or refresh_token,
                "id_token": tokens.id_token or current.get("id_token"),
                "expires_at": tokens.expires_at,
                "sub": tokens.sub or current.get("sub"),
            }
        )
        await self._store_session(session_id, updated)
        return updated

    async def delete_session(self, session_id: str) -> None:
        await self._store.delete(f"{SESSION_KEY_PREFIX}{session_id}")

    async def revoke_session(self, session_id: str) -> None:
        session = await self.get_session(session_id)
        await self.delete_session(session_id)
        if not session:
            return
        refresh_token = session.get("refresh_token")
        if not isinstance(refresh_token, str) or not refresh_token:
            return
        if not self.is_configured:
            return
        try:
            async with aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(
                    total=float(self._settings.INTERNAL_API_TIMEOUT_SECONDS)
                )
            ) as http:
                async with http.post(
                    f"{self.identity_api_url}/token/revocation",
                    data={
                        "token": refresh_token,
                        "token_type_hint": "refresh_token",
                    },
                    auth=aiohttp.BasicAuth(self.client_id, self.client_secret),
                ) as response:
                    if response.status >= 400:
                        logger.warning(
                            "Identity refresh-token revocation answered %s",
                            response.status,
                        )
        except (aiohttp.ClientError, TimeoutError) as error:
            logger.warning("Identity refresh-token revocation failed: %s", error)

    # -- token endpoint ---------------------------------------------------

    async def _token_request(self, form: dict[str, str]) -> _Tokens:
        self._require_configured()
        timeout = aiohttp.ClientTimeout(
            total=float(self._settings.INTERNAL_API_TIMEOUT_SECONDS)
        )
        try:
            async with aiohttp.ClientSession(timeout=timeout) as http:
                async with http.post(
                    f"{self.identity_api_url}/token",
                    data=form,
                    auth=aiohttp.BasicAuth(self.client_id, self.client_secret),
                ) as response:
                    try:
                        body = await response.json(content_type=None)
                    except ValueError as error:
                        raise AdminOidcUnavailableError(
                            "Identity returned an invalid token response"
                        ) from error
                    if response.status >= 500:
                        raise AdminOidcUnavailableError(
                            f"Identity token endpoint answered {response.status}"
                        )
                    if response.status >= 400:
                        raise AdminOidcTokenError(
                            str(body.get("error") or f"HTTP {response.status}")
                            if isinstance(body, dict)
                            else f"HTTP {response.status}"
                        )
        except (aiohttp.ClientError, TimeoutError) as error:
            raise AdminOidcUnavailableError(
                "Identity token endpoint is unavailable"
            ) from error

        access_token = body.get("access_token") if isinstance(body, dict) else None
        if not isinstance(access_token, str) or not access_token:
            raise AdminOidcUnavailableError(
                "Identity returned an invalid token response"
            )
        expires_in = body.get("expires_in") if isinstance(body, dict) else None
        if not isinstance(expires_in, (int, float)) or isinstance(expires_in, bool):
            expires_in = float(self._settings.IDENTITY_ACCESS_TOKEN_TTL_SECONDS)
        claims = _decode_unverified(access_token)
        sub = claims.get("sub") if isinstance(claims.get("sub"), str) else None
        refresh_token = body.get("refresh_token") if isinstance(body, dict) else None
        id_token = body.get("id_token") if isinstance(body, dict) else None
        return _Tokens(
            access_token=access_token,
            refresh_token=refresh_token if isinstance(refresh_token, str) else None,
            id_token=id_token if isinstance(id_token, str) else None,
            expires_at=time.time() + float(expires_in),
            sub=sub,
        )


def build_service(settings: Settings) -> AdminOidcService:
    return AdminOidcService(settings)
