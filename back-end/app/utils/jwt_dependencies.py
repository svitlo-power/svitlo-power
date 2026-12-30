from collections.abc import AsyncIterator
from functools import lru_cache

import jwt
from fastapi import Depends, HTTPException, Query, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi_injector import Injected
from jwt import PyJWKClient
from jwt.exceptions import PyJWKClientConnectionError, PyJWKClientError, PyJWTError
from starlette.concurrency import run_in_threadpool
from starlette.status import (
    HTTP_401_UNAUTHORIZED,
    HTTP_403_FORBIDDEN,
    HTTP_503_SERVICE_UNAVAILABLE,
)

from app.settings import Settings
from app.utils.delegation_context import oidc_subject_token
from shared.features import FeatureFlag, feature_flags
from shared.utils.jwt_utils import decode_jwt, InvalidTokenError


security = HTTPBearer()
security_optional = HTTPBearer(auto_error=False)

OIDC_ADMIN_ROLE = "admin"
OIDC_REPORTER_ROLE = "reporter"
VALID_REPORT_MODES = frozenset({"ping", "event"})


def _delegatable_subject_token(claims: dict, token: str) -> str | None:
    """Only provider-issued tokens can go through Identity token exchange.

    Long-lived reporter tokens are signed by Identity but are not OIDC provider
    access tokens, so the admin-bff token-exchange grant rejects them. They are
    already authorized by the back-end and Processing calls use the internal
    service credential instead.
    """
    return token if claims.get("client_id") else None


def _is_oidc_claims(claims: dict | None) -> bool:
    """Identity-issued tokens carry the issuer claim; legacy HS256 tokens do not."""
    return bool(claims and claims.get("iss"))


def _claim_roles(claims: dict | None) -> list[str]:
    roles = claims.get("roles") if claims else None
    if not isinstance(roles, list):
        return []
    return [role for role in roles if isinstance(role, str)]


@lru_cache(maxsize=8)
def _jwks_client(jwks_uri: str, timeout_seconds: float = 10.0) -> PyJWKClient:
    return PyJWKClient(
        jwks_uri,
        cache_jwk_set=True,
        lifespan=300,
        timeout=timeout_seconds,
    )


def _invalid_token() -> HTTPException:
    return HTTPException(
        status_code=HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired JWT token",
    )


async def _decode_oidc_token(token: str, settings: Settings) -> dict:
    issuer = (settings.IDENTITY_ISSUER or "").rstrip("/")
    jwks_base_url = (settings.IDENTITY_API_URL or issuer).rstrip("/")
    audience = settings.IDENTITY_PROCESSING_AUDIENCE
    if not issuer or not jwks_base_url or not audience:
        raise HTTPException(
            status_code=HTTP_503_SERVICE_UNAVAILABLE,
            detail="Identity OIDC is not configured",
        )

    try:
        signing_key = await run_in_threadpool(
            _jwks_client(
                f"{jwks_base_url}/.well-known/jwks.json",
                float(settings.INTERNAL_API_TIMEOUT_SECONDS),
            )
            .get_signing_key_from_jwt,
            token,
        )
    except PyJWKClientConnectionError as error:
        raise HTTPException(
            status_code=HTTP_503_SERVICE_UNAVAILABLE,
            detail="Identity JWKS is unavailable",
        ) from error
    except PyJWKClientError as error:
        raise _invalid_token() from error

    try:
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            issuer=issuer,
            audience=audience,
            # Long-lived reporter tokens have no exp; expired tokens are still
            # rejected whenever an exp claim is present.
            options={"require": ["iss", "aud", "sub"]},
        )
    except PyJWTError as error:
        raise _invalid_token() from error
    if not isinstance(claims.get("sub"), str) or not claims["sub"]:
        raise _invalid_token()
    return claims


async def _resolve_admin_session(
    request: Request | None,
    response: Response | None,
    settings: Settings,
) -> dict | None:
    if request is None or not feature_flags.is_enabled(
        FeatureFlag.ADMIN_UI_OIDC_ENABLED
    ):
        return None
    session_id = request.cookies.get(settings.ADMIN_UI_SESSION_COOKIE_NAME)
    if not session_id:
        return None

    from app.services.admin_oidc import (
        AdminOidcNotConfiguredError,
        AdminOidcUnavailableError,
        build_service,
        verify_csrf_token,
    )

    service = build_service(settings)
    try:
        session = await service.load_valid_session(session_id)
    except AdminOidcNotConfiguredError as error:
        raise HTTPException(
            status_code=HTTP_503_SERVICE_UNAVAILABLE,
            detail="Identity OIDC is not configured",
        ) from error
    except AdminOidcUnavailableError as error:
        raise HTTPException(
            status_code=502, detail="Identity Service is unavailable"
        ) from error

    if not session:
        if response is not None:
            response.delete_cookie(
                key=settings.ADMIN_UI_SESSION_COOKIE_NAME,
                path="/",
                httponly=True,
                secure=bool(settings.ADMIN_UI_SESSION_COOKIE_SECURE),
                samesite="lax",
            )
        return None

    if request.method.upper() not in ("GET", "HEAD", "OPTIONS"):
        if not verify_csrf_token(session, request.headers.get("x-csrf-token")):
            raise HTTPException(
                status_code=HTTP_403_FORBIDDEN, detail="Invalid CSRF token"
            )
    return session


def _settings_from_request(request: Request | None) -> Settings | None:
    state = getattr(getattr(request, "app", None), "state", None)
    if state is None:
        return None
    settings = getattr(state, "settings", None)
    if settings is not None:
        return settings
    injector = getattr(state, "injector", None)
    if injector is not None:
        return injector.get(Settings)
    return None


async def get_current_jwt(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(security_optional),
    response: Response = None,  # type: ignore[assignment]
) -> AsyncIterator[dict]:
    token = credentials.credentials if credentials is not None else None
    settings = _settings_from_request(request)
    if token is None:
        if settings is not None:
            session = await _resolve_admin_session(request, response, settings)
            if session is not None:
                token = str(session["access_token"])
    if not token:
        raise _invalid_token()
    if settings is None:
        raise _invalid_token()

    try:
        unverified_claims = jwt.decode(
            token,
            options={
                "verify_signature": False,
                "verify_exp": False,
                "verify_aud": False,
                "verify_iss": False,
                "verify_nbf": False,
                "verify_iat": False,
                "verify_sub": False,
                "verify_jti": False,
            },
            algorithms=["RS256", "HS256"],
        )
    except PyJWTError:
        unverified_claims = {}

    issuer = unverified_claims.get("iss")
    if issuer:
        expected_issuer = (settings.IDENTITY_ISSUER or "").rstrip("/")
        if not expected_issuer:
            raise HTTPException(
                status_code=HTTP_503_SERVICE_UNAVAILABLE,
                detail="Identity OIDC is not configured",
            )
        if issuer != expected_issuer:
            raise _invalid_token()
        claims = await _decode_oidc_token(token, settings)
        context_token = oidc_subject_token.set(
            _delegatable_subject_token(claims, token)
        )
    else:
        try:
            claims = decode_jwt(token, settings.JWT_SECRET_KEY)
        except InvalidTokenError as error:
            raise _invalid_token() from error
        context_token = oidc_subject_token.set(None)

    try:
        yield claims
    finally:
        oidc_subject_token.reset(context_token)

def jwt_required(current_claims: dict = Depends(get_current_jwt)):
    if _is_oidc_claims(current_claims):
        if not feature_flags.is_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED):
            raise _invalid_token()
        if OIDC_ADMIN_ROLE not in _claim_roles(current_claims):
            raise HTTPException(
                status_code=HTTP_403_FORBIDDEN,
                detail="Admin role required"
            )
        return current_claims
    if current_claims.get("is_reporter", False):
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="Reporter users can only access /api/ext-data/grid-power"
        )
    return current_claims

def jwt_refresh_required(current_claims: dict = Depends(get_current_jwt)):
    if current_claims.get("type") != "refresh":
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="Refresh token required"
        )
    return current_claims

async def _verify_active_reporter_account(
    claims: dict,
    request: Request | None,
) -> None:
    """Check the current Identity account for trusted reporter state.

    The token carries `report_mode` as a convenience claim, but the resource
    server confirms the account is still active, still a reporter, and still
    authorized for the same mode. This rejects deactivated, non-reporter, and
    mode-changed accounts even for otherwise valid long-lived tokens.
    """
    settings = _settings_from_request(request)
    if settings is None:
        return
    sub = claims.get("sub")
    if not isinstance(sub, str) or not sub:
        raise _invalid_token()

    from app.routes.identity_api import call_identity

    account = await call_identity(
        settings,
        "users.bySub",
        lambda client: client.get(f"/internal/v1/users/by-sub/{sub}"),
    )
    if not isinstance(account, dict):
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="Reporter account is inactive or missing",
        )
    account_roles = account.get("roles")
    if not isinstance(account_roles, list) or OIDC_REPORTER_ROLE not in account_roles:
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="Reporter role required",
        )
    account_mode = account.get("reportMode")
    if account_mode not in VALID_REPORT_MODES:
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="Reporter account has an invalid report mode",
        )
    if claims.get("report_mode") != account_mode:
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="Reporter report mode is no longer valid for this account",
        )


async def jwt_reporter_only(
    current_claims: dict = Depends(get_current_jwt),
    request: Request = None,
):
    if _is_oidc_claims(current_claims):
        if OIDC_REPORTER_ROLE not in _claim_roles(current_claims):
            raise HTTPException(
                status_code=HTTP_403_FORBIDDEN,
                detail="This endpoint is only accessible for reporter users"
            )
        report_mode = current_claims.get("report_mode")
        if report_mode not in VALID_REPORT_MODES:
            raise HTTPException(
                status_code=HTTP_403_FORBIDDEN,
                detail="Reporter token has an invalid report mode",
            )
        await _verify_active_reporter_account(current_claims, request)
        return current_claims

    if not current_claims.get("is_reporter", False):
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="This endpoint is only accessible for reporter users"
        )
    if not feature_flags.is_enabled(FeatureFlag.LEGACY_REPORTER_AUTH_ENABLED):
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="Legacy reporter tokens are disabled",
        )
    return current_claims

def get_jwt_from_query(
    token: str | None = Query(default=None),
    settings: Settings = Injected(Settings),
):
    if token is None:
        return None

    try:
        return decode_jwt(token, settings.JWT_SECRET_KEY)
    except Exception:
        raise HTTPException(
            status_code=HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
        )

async def get_optional_auth_claims(
    request: Request,
    token: str | None = Query(default=None),
):
    """Authentication for SSE: legacy query token or the BFF session cookie."""
    settings = _settings_from_request(request)
    if token:
        if settings is None:
            raise HTTPException(
                status_code=HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired token",
            )
        try:
            return decode_jwt(token, settings.JWT_SECRET_KEY)
        except Exception:
            raise HTTPException(
                status_code=HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired token",
            )
    if settings is None:
        return None
    session = await _resolve_admin_session(request, None, settings)
    if session is None:
        return None
    return await _decode_oidc_token(str(session["access_token"]), settings)


def get_jwt_username(claims: dict | None) -> str | None:
    """Username used by user-facing routes.

    OIDC access tokens carry an immutable UUID `sub`; `preferred_username` is
    the human-readable name the legacy routes expect.
    """
    if not claims:
        return None
    preferred = claims.get("preferred_username")
    if isinstance(preferred, str) and preferred:
        return preferred
    sub = claims.get("sub")
    return sub if isinstance(sub, str) else None


def is_authenticated(claims: dict | None) -> bool:
    return claims is not None and claims.get("sub") is not None

def get_identity(claims: dict | None):
    return claims.get("sub") if claims else None

async def get_current_jwt_optional(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(security_optional),
) -> AsyncIterator[dict | None]:
    """Optional authentication for public endpoints.

    Returns None for anonymous requests, but validates a bearer token or the
    admin BFF session cookie when present.
    """
    settings = _settings_from_request(request)
    token = credentials.credentials if credentials is not None else None
    if token is None and settings is not None:
        session = await _resolve_admin_session(request, None, settings)
        if session is not None:
            token = str(session["access_token"])
    if not token:
        yield None
        return
    if settings is None:
        raise _invalid_token()

    try:
        unverified = jwt.decode(
            token,
            options={
                "verify_signature": False,
                "verify_exp": False,
                "verify_aud": False,
                "verify_iss": False,
                "verify_nbf": False,
                "verify_iat": False,
                "verify_sub": False,
                "verify_jti": False,
            },
            algorithms=["RS256", "HS256"],
        )
    except PyJWTError:
        unverified = {}

    issuer = unverified.get("iss")
    if issuer:
        claims = await _decode_oidc_token(token, settings)
        context_token = oidc_subject_token.set(
            _delegatable_subject_token(claims, token)
        )
    else:
        try:
            claims = decode_jwt(token, settings.JWT_SECRET_KEY)
        except InvalidTokenError as error:
            raise _invalid_token() from error
        context_token = oidc_subject_token.set(None)
    try:
        yield claims
    finally:
        oidc_subject_token.reset(context_token)
