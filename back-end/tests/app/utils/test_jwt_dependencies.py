"""Tests for app/utils/jwt_dependencies.py."""
from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from aiohttp import web
import jwt
import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from jwt.exceptions import PyJWKClientConnectionError
from jwt.algorithms import RSAAlgorithm
from cryptography.hazmat.primitives.asymmetric import rsa
from starlette.status import (
    HTTP_401_UNAUTHORIZED,
    HTTP_403_FORBIDDEN,
    HTTP_503_SERVICE_UNAVAILABLE,
)

from app.utils.jwt_dependencies import (
    get_current_jwt,
    jwt_required,
    jwt_refresh_required,
    jwt_reporter_only,
    get_jwt_from_query,
    is_authenticated,
    get_identity,
    get_current_jwt_optional,
)
from app.utils.delegation_context import oidc_subject_token


def _request(settings):
    request = MagicMock()
    request.app.state.settings = settings
    request.cookies = {}
    request.method = "GET"
    request.headers = {}
    return request


async def dependency_result(dependency):
    try:
        return await anext(dependency)
    finally:
        await dependency.aclose()


def oidc_settings(settings):
    from shared.features import FeatureFlag, feature_flags

    feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
    settings.IDENTITY_ISSUER = "https://identity.example.test"
    settings.IDENTITY_API_URL = "http://identity.internal"
    settings.IDENTITY_PROCESSING_AUDIENCE = "processing"
    return settings


def oidc_token(private_key, **claims):
    return jwt.encode(
        {
            "iss": "https://identity.example.test",
            "sub": "identity-user",
            "aud": "processing",
            "iat": datetime.now(timezone.utc),
            "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
            **claims,
        },
        private_key,
        algorithm="RS256",
        headers={"kid": "test-key"},
    )


async def serve_jwks(jwk):
    async def get_jwks(_request):
        return web.json_response({"keys": [jwk]})

    app = web.Application()
    app.router.add_get("/.well-known/jwks.json", get_jwks)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    return runner, f"http://127.0.0.1:{port}"


class TestGetCurrentJwt:
    @pytest.mark.asyncio
    async def test_valid_token_returns_claims(self, mock_settings):
        from shared.utils.jwt_utils import create_access_token

        token = create_access_token(
            identity="testuser",
            expires=timedelta(minutes=30),
            secret_key=mock_settings.JWT_SECRET_KEY,
        )
        credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)

        with patch("app.utils.jwt_dependencies.Injected", return_value=mock_settings):
            result = await dependency_result(
                get_current_jwt(_request(mock_settings), credentials)
            )
            assert result["sub"] == "testuser"
            assert result["type"] == "access"

    @pytest.mark.asyncio
    async def test_invalid_token_raises_401(self, mock_settings):
        credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials="invalid-token")

        with pytest.raises(HTTPException) as exc_info:
            await dependency_result(get_current_jwt(_request(mock_settings), credentials))

        assert exc_info.value.status_code == HTTP_401_UNAUTHORIZED
        assert "Invalid or expired JWT token" in exc_info.value.detail

    @pytest.mark.asyncio
    async def test_oidc_token_is_verified_and_available_for_token_exchange(
        self, mock_settings
    ):
        settings = oidc_settings(mock_settings)
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        token = oidc_token(private_key, client_id="admin-ui")
        jwks_client = MagicMock()
        jwks_client.get_signing_key_from_jwt.return_value = SimpleNamespace(
            key=private_key.public_key()
        )
        credentials = HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=token
        )

        with patch("app.utils.jwt_dependencies._jwks_client", return_value=jwks_client):
            dependency = get_current_jwt(_request(settings), credentials)
            claims = await anext(dependency)
            try:
                assert claims["sub"] == "identity-user"
                assert oidc_subject_token.get() == token
            finally:
                await dependency.aclose()

        assert oidc_subject_token.get() is None

    @pytest.mark.asyncio
    async def test_reporter_token_is_validated_without_token_exchange(
        self, mock_settings
    ):
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        settings = oidc_settings(mock_settings)
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        token = oidc_token(
            private_key, roles=["reporter"], report_mode="event"
        )
        jwks_client = MagicMock()
        jwks_client.get_signing_key_from_jwt.return_value = SimpleNamespace(
            key=private_key.public_key()
        )
        credentials = HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=token
        )

        with patch("app.utils.jwt_dependencies._jwks_client", return_value=jwks_client):
            dependency = get_current_jwt(_request(settings), credentials)
            claims = await anext(dependency)
            try:
                assert claims["roles"] == ["reporter"]
                assert claims["report_mode"] == "event"
                assert oidc_subject_token.get() is None
            finally:
                await dependency.aclose()

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "claims",
        [
            {"iss": "https://wrong.example.test"},
            {"aud": "wrong-audience"},
            {"exp": datetime.now(timezone.utc) - timedelta(seconds=1)},
        ],
    )
    async def test_invalid_oidc_token_is_rejected(self, mock_settings, claims):
        settings = oidc_settings(mock_settings)
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        token = oidc_token(private_key, **claims)
        jwks_client = MagicMock()
        jwks_client.get_signing_key_from_jwt.return_value = SimpleNamespace(
            key=private_key.public_key()
        )
        credentials = HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=token
        )

        with patch("app.utils.jwt_dependencies._jwks_client", return_value=jwks_client):
            with pytest.raises(HTTPException) as exc_info:
                await dependency_result(get_current_jwt(_request(settings), credentials))
        assert exc_info.value.status_code == HTTP_401_UNAUTHORIZED

    @pytest.mark.asyncio
    async def test_oidc_jwks_outage_is_service_unavailable(self, mock_settings):
        settings = oidc_settings(mock_settings)
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        token = oidc_token(private_key)
        jwks_client = MagicMock()
        jwks_client.get_signing_key_from_jwt.side_effect = (
            PyJWKClientConnectionError("Identity unavailable")
        )
        credentials = HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=token
        )

        with patch("app.utils.jwt_dependencies._jwks_client", return_value=jwks_client):
            with pytest.raises(HTTPException) as exc_info:
                await dependency_result(get_current_jwt(_request(settings), credentials))
        assert exc_info.value.status_code == HTTP_503_SERVICE_UNAVAILABLE

    def test_jwks_cache_lifetime_is_five_minutes(self):
        from app.utils.jwt_dependencies import _jwks_client

        _jwks_client.cache_clear()
        with patch("app.utils.jwt_dependencies.PyJWKClient") as client_factory:
            _jwks_client("http://identity.internal/.well-known/jwks.json")
        client_factory.assert_called_once_with(
            "http://identity.internal/.well-known/jwks.json",
            cache_jwk_set=True,
            lifespan=300,
            timeout=10.0,
        )
        _jwks_client.cache_clear()

    @pytest.mark.asyncio
    async def test_cached_jwks_verifies_existing_oidc_token_during_identity_outage(
        self, mock_settings
    ):
        from app.utils.jwt_dependencies import _jwks_client

        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        jwk = json.loads(RSAAlgorithm.to_jwk(private_key.public_key()))
        jwk["kid"] = "test-key"
        runner, identity_url = await serve_jwks(jwk)
        settings = oidc_settings(mock_settings)
        settings.IDENTITY_API_URL = identity_url
        token = jwt.encode(
            {
                "iss": settings.IDENTITY_ISSUER,
                "sub": "identity-user",
                "aud": "processing",
                "iat": datetime.now(timezone.utc),
                "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
            },
            private_key,
            algorithm="RS256",
            headers={"kid": "test-key"},
        )
        credentials = HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=token
        )
        _jwks_client.cache_clear()
        runner_active = True

        try:
            assert (
                await dependency_result(get_current_jwt(_request(settings), credentials))
            )["sub"] == "identity-user"
            await runner.cleanup()
            runner_active = False
            assert (
                await dependency_result(get_current_jwt(_request(settings), credentials))
            )["sub"] == "identity-user"
        finally:
            if runner_active:
                await runner.cleanup()
            _jwks_client.cache_clear()


class TestAdminSessionResolution:
    @pytest.mark.asyncio
    async def test_session_cookie_resolves_valid_session(self, mock_settings):
        from app.utils.jwt_dependencies import _resolve_admin_session
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        settings = oidc_settings(mock_settings)
        service = MagicMock()
        service.load_valid_session = AsyncMock(
            return_value={"access_token": "oidc-access", "csrf_token": "csrf"}
        )
        request = SimpleNamespace(
            cookies={settings.ADMIN_UI_SESSION_COOKIE_NAME: "sid"},
            method="GET",
            headers={},
        )
        try:
            with patch(
                "app.services.admin_oidc.build_service", return_value=service
            ):
                session = await _resolve_admin_session(
                    request, MagicMock(), settings
                )
        finally:
            feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)
        assert session["access_token"] == "oidc-access"
        service.load_valid_session.assert_awaited_once_with("sid")

    @pytest.mark.asyncio
    async def test_mutating_session_request_requires_matching_csrf(
        self, mock_settings
    ):
        from app.utils.jwt_dependencies import _resolve_admin_session
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        settings = oidc_settings(mock_settings)
        service = MagicMock()
        service.load_valid_session = AsyncMock(
            return_value={"access_token": "oidc-access", "csrf_token": "csrf"}
        )
        request = SimpleNamespace(
            cookies={settings.ADMIN_UI_SESSION_COOKIE_NAME: "sid"},
            method="POST",
            headers={"x-csrf-token": "wrong"},
        )
        try:
            with patch(
                "app.services.admin_oidc.build_service", return_value=service
            ):
                with pytest.raises(HTTPException) as exc_info:
                    await _resolve_admin_session(request, MagicMock(), settings)
        finally:
            feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN

    @pytest.mark.asyncio
    async def test_mutating_session_request_accepts_valid_csrf(
        self, mock_settings
    ):
        from app.utils.jwt_dependencies import _resolve_admin_session
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        settings = oidc_settings(mock_settings)
        service = MagicMock()
        service.load_valid_session = AsyncMock(
            return_value={"access_token": "oidc-access", "csrf_token": "csrf"}
        )
        request = SimpleNamespace(
            cookies={settings.ADMIN_UI_SESSION_COOKIE_NAME: "sid"},
            method="POST",
            headers={"x-csrf-token": "csrf"},
        )
        try:
            with patch(
                "app.services.admin_oidc.build_service", return_value=service
            ):
                session = await _resolve_admin_session(
                    request, MagicMock(), settings
                )
        finally:
            feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, False)
        assert session["csrf_token"] == "csrf"


class TestJwtRequired:
    @pytest.mark.asyncio
    async def test_reporter_raises_403(self):
        claims = {"sub": "reporter", "is_reporter": True}
        with pytest.raises(HTTPException) as exc_info:
            jwt_required(claims)
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN

    @pytest.mark.asyncio
    async def test_non_reporter_returns_claims(self):
        claims = {"sub": "user", "is_reporter": False}
        result = jwt_required(claims)
        assert result == claims

    @pytest.mark.asyncio
    async def test_no_reporter_flag_returns_claims(self):
        claims = {"sub": "user"}
        result = jwt_required(claims)
        assert result == claims

    @pytest.mark.asyncio
    async def test_oidc_admin_role_grants_admin_access(self, mock_settings):
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        claims = {
            "iss": "https://identity.example.test",
            "sub": "user-sub",
            "roles": ["admin"],
        }
        assert jwt_required(claims) == claims

    @pytest.mark.asyncio
    async def test_oidc_reporter_role_alone_does_not_grant_admin(self):
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        claims = {
            "iss": "https://identity.example.test",
            "sub": "reporter-sub",
            "roles": ["reporter"],
        }
        with pytest.raises(HTTPException) as exc_info:
            jwt_required(claims)
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN

    @pytest.mark.asyncio
    async def test_oidc_combined_roles_grant_admin_access(self):
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        claims = {
            "iss": "https://identity.example.test",
            "sub": "combined-sub",
            "roles": ["admin", "reporter"],
        }
        assert jwt_required(claims) == claims

    @pytest.mark.asyncio
    async def test_oidc_missing_roles_does_not_grant_admin(self):
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.ADMIN_UI_OIDC_ENABLED, True)
        claims = {"iss": "https://identity.example.test", "sub": "user-sub"}
        with pytest.raises(HTTPException) as exc_info:
            jwt_required(claims)
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN


class TestJwtRefreshRequired:
    @pytest.mark.asyncio
    async def test_access_token_raises_403(self):
        claims = {"sub": "user", "type": "access"}
        with pytest.raises(HTTPException) as exc_info:
            jwt_refresh_required(claims)
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN

    @pytest.mark.asyncio
    async def test_refresh_token_returns_claims(self):
        claims = {"sub": "user", "type": "refresh"}
        result = jwt_refresh_required(claims)
        assert result == claims


class TestJwtReporterOnly:
    @pytest.mark.asyncio
    async def test_non_reporter_raises_403(self):
        claims = {"sub": "user", "is_reporter": False}
        with pytest.raises(HTTPException) as exc_info:
            await jwt_reporter_only(claims)
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN

    @pytest.mark.asyncio
    async def test_reporter_returns_claims(self):
        claims = {"sub": "reporter", "is_reporter": True}
        result = await jwt_reporter_only(claims)
        assert result == claims

    @pytest.mark.asyncio
    async def test_legacy_reporter_token_rejected_when_legacy_auth_disabled(self):
        from shared.features import FeatureFlag, feature_flags

        feature_flags.set_enabled(FeatureFlag.LEGACY_REPORTER_AUTH_ENABLED, False)
        try:
            claims = {"sub": "reporter", "is_reporter": True}
            with pytest.raises(HTTPException) as exc_info:
                await jwt_reporter_only(claims)
            assert exc_info.value.status_code == HTTP_403_FORBIDDEN
        finally:
            feature_flags.set_enabled(
                FeatureFlag.LEGACY_REPORTER_AUTH_ENABLED, True
            )

    @pytest.mark.asyncio
    async def test_oidc_reporter_returns_claims(self):
        claims = {
            "iss": "https://identity.example.test",
            "sub": "reporter-sub",
            "roles": ["reporter"],
            "report_mode": "ping",
        }
        result = await jwt_reporter_only(claims)
        assert result == claims

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "roles,report_mode",
        [
            (["admin"], "ping"),
            (["reporter"], None),
            (["reporter"], "invalid"),
            ([], "event"),
        ],
    )
    async def test_oidc_reporter_token_requires_role_and_valid_mode(
        self, roles, report_mode
    ):
        claims = {
            "iss": "https://identity.example.test",
            "sub": "reporter-sub",
            "roles": roles,
        }
        if report_mode is not None:
            claims["report_mode"] = report_mode
        with pytest.raises(HTTPException) as exc_info:
            await jwt_reporter_only(claims)
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN

    @pytest.mark.asyncio
    async def test_oidc_combined_roles_can_report(self):
        claims = {
            "iss": "https://identity.example.test",
            "sub": "combined-sub",
            "roles": ["admin", "reporter"],
            "report_mode": "event",
        }
        result = await jwt_reporter_only(claims)
        assert result == claims

    @pytest.mark.asyncio
    async def test_oidc_reporter_account_validation_rejects_inactive_or_changed(
        self, mock_settings
    ):
        settings = oidc_settings(mock_settings)
        claims = {
            "iss": "https://identity.example.test",
            "sub": "reporter-sub",
            "roles": ["reporter"],
            "report_mode": "ping",
        }
        with patch(
            "app.routes.identity_api.call_identity",
            new=AsyncMock(return_value=None),
        ):
            with pytest.raises(HTTPException) as exc_info:
                await jwt_reporter_only(claims, _request(settings))
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN

        with patch(
            "app.routes.identity_api.call_identity",
            new=AsyncMock(
                return_value={
                    "isActive": True,
                    "isReporter": True,
                    "roles": ["reporter"],
                    "reportMode": "event",
                }
            ),
        ):
            with pytest.raises(HTTPException) as exc_info:
                await jwt_reporter_only(claims, _request(settings))
        assert exc_info.value.status_code == HTTP_403_FORBIDDEN

        with patch(
            "app.routes.identity_api.call_identity",
            new=AsyncMock(
                return_value={
                    "isActive": True,
                    "isReporter": True,
                    "roles": ["reporter"],
                    "reportMode": "ping",
                }
            ),
        ):
            assert await jwt_reporter_only(claims, _request(settings)) == claims


class TestGetJwtFromQuery:
    @pytest.mark.asyncio
    async def test_none_token_returns_none(self, mock_settings):
        result = get_jwt_from_query(None, mock_settings)
        assert result is None

    @pytest.mark.asyncio
    async def test_valid_token_returns_claims(self, mock_settings):
        from shared.utils.jwt_utils import create_access_token

        token = create_access_token(
            identity="testuser",
            expires=timedelta(minutes=30),
            secret_key=mock_settings.JWT_SECRET_KEY,
        )
        result = get_jwt_from_query(token, mock_settings)
        assert result["sub"] == "testuser"

    @pytest.mark.asyncio
    async def test_invalid_token_raises_401(self, mock_settings):
        with pytest.raises(HTTPException) as exc_info:
            await get_jwt_from_query("invalid", mock_settings)
        assert exc_info.value.status_code == HTTP_401_UNAUTHORIZED


class TestIsAuthenticated:
    def test_none_claims_returns_false(self):
        assert is_authenticated(None) is False

    def test_claims_without_sub_returns_false(self):
        assert is_authenticated({"type": "access"}) is False

    def test_claims_with_sub_returns_true(self):
        assert is_authenticated({"sub": "user"}) is True


class TestGetIdentity:
    def test_none_claims_returns_none(self):
        assert get_identity(None) is None

    def test_claims_without_sub_returns_none(self):
        assert get_identity({"type": "access"}) is None

    def test_claims_with_sub_returns_sub(self):
        assert get_identity({"sub": "user"}) == "user"


class TestGetCurrentJwtOptional:
    @pytest.mark.asyncio
    async def test_none_credentials_returns_none(self, mock_settings):
        result = await dependency_result(
            get_current_jwt_optional(_request(mock_settings), None)
        )
        assert result is None

    @pytest.mark.asyncio
    async def test_valid_token_returns_claims(self, mock_settings):
        from shared.utils.jwt_utils import create_access_token

        token = create_access_token(
            identity="testuser",
            expires=timedelta(minutes=30),
            secret_key=mock_settings.JWT_SECRET_KEY,
        )
        credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
        result = await dependency_result(
            get_current_jwt_optional(_request(mock_settings), credentials)
        )
        assert result["sub"] == "testuser"

    @pytest.mark.asyncio
    async def test_invalid_token_raises_401(self, mock_settings):
        credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials="invalid")
        with pytest.raises(HTTPException) as exc_info:
            await dependency_result(
                get_current_jwt_optional(_request(mock_settings), credentials)
            )
        assert exc_info.value.status_code == HTTP_401_UNAUTHORIZED
