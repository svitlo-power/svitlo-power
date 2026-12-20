from collections.abc import AsyncIterator
from functools import lru_cache

import jwt
from fastapi import Depends, HTTPException, Query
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
from shared.utils.jwt_utils import decode_jwt, InvalidTokenError
from shared.features import FeatureFlag, feature_flags


security = HTTPBearer()
security_optional = HTTPBearer(auto_error=False)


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
            options={"require": ["exp", "iss", "aud", "sub"]},
        )
    except PyJWTError as error:
        raise _invalid_token() from error
    if not isinstance(claims.get("sub"), str) or not claims["sub"]:
        raise _invalid_token()
    return claims


async def get_current_jwt(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    settings: Settings = Injected(Settings),
) -> AsyncIterator[dict]:
    token = credentials.credentials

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
        if not feature_flags.is_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED):
            raise _invalid_token()
        if not expected_issuer:
            raise HTTPException(
                status_code=HTTP_503_SERVICE_UNAVAILABLE,
                detail="Identity OIDC is not configured",
            )
        if issuer != expected_issuer:
            raise _invalid_token()
        claims = await _decode_oidc_token(token, settings)
        context_token = oidc_subject_token.set(token)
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

def jwt_reporter_only(current_claims: dict = Depends(get_current_jwt)):
    if not current_claims.get("is_reporter", False):
        raise HTTPException(
            status_code=HTTP_403_FORBIDDEN,
            detail="This endpoint is only accessible for reporter users"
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

def is_authenticated(claims: dict | None) -> bool:
    return claims is not None and claims.get("sub") is not None

def get_identity(claims: dict | None):
    return claims.get("sub") if claims else None

def get_current_jwt_optional(
    credentials: HTTPAuthorizationCredentials | None = Depends(security_optional),
    settings: Settings = Injected(Settings),
):
    """Optional JWT verification - returns None if no token provided, 
    but validates the token if one is present."""
    if credentials is None:
        return None
    
    token = credentials.credentials
    try:
        return decode_jwt(token, settings.JWT_SECRET_KEY)
    except InvalidTokenError:
        raise HTTPException(
            status_code=HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired JWT token"
        )
