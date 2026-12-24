from functools import lru_cache
import os

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from shared.settings.base import BaseAppSettings, BaseDeyeAppSettings, BaseJWTSettings, BaseMongoSettings, BaseRedisSettings
from shared.utils import generate_secret_key


class Settings(BaseSettings, BaseAppSettings, BaseDeyeAppSettings, BaseJWTSettings, BaseMongoSettings, BaseRedisSettings):
    model_config = SettingsConfigDict(
        env_file="../.env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore"
    )

    # -------------------------
    # Core
    # -------------------------

    SECRET_KEY: str = Field(default_factory=lambda: generate_secret_key(32))
    INTERNAL_API_TOKEN: str | None = None
    INTERNAL_API_TIMEOUT_SECONDS: float = Field(default=10.0, gt=0)
    # Base URL of the NestJS `processing` service. The back-end is the only
    # caller of its `/internal/v1` surface.
    PROCESSING_API_URL: str | None = None
    # Private Identity Service API used for the Phase 7.4 user/history cutover.
    IDENTITY_API_URL: str | None = None
    IDENTITY_ISSUER: str | None = None
    IDENTITY_PROCESSING_AUDIENCE: str = "processing"
    IDENTITY_ADMIN_BFF_CLIENT_ID: str = "admin-bff"
    IDENTITY_ADMIN_BFF_CLIENT_SECRET: str | None = None
    IDENTITY_ACCESS_TOKEN_TTL_SECONDS: int = 300
    # Public origin of the Admin UI host. Browser-facing OIDC endpoints and
    # cookies are served through this host and relayed by the BFF.
    ADMIN_UI_BASE_URL: str = "http://localhost:5006"
    ADMIN_UI_SESSION_COOKIE_NAME: str = "svitlo_admin_session"
    ADMIN_UI_SESSION_TTL_SECONDS: int = 1209600
    ADMIN_UI_SESSION_COOKIE_SECURE: bool = True
    ADMIN_UI_OIDC_SCOPE: str = "openid profile offline_access"

    # -------------------------
    # Telegram
    # -------------------------
    TG_HOOK_BASE_URL: str | None = None

    BOT_TIMEZONE: str = "utc"

    # -------------------------
    # Push notifications (FCM)
    # -------------------------
    # Service account JSON or a path to the JSON file
    FIREBASE_CREDENTIALS: str | None = None

    # -------------------------
    # Auth / Admin
    # -------------------------
    ADMIN_USER: str | None = None
    ADMIN_PASSWORD: str | None = None

    # -------------------------
    # Other
    # -------------------------
    HOST: str = "127.0.0.1"
    STATISTIC_KEEP_DAYS: int = 3
    SSE_PING_INTERVAL: int = 45


class ProductionSettings(Settings):
    DEBUG: bool = False
    SESSION_COOKIE_HTTPONLY: bool = True
    REMEMBER_COOKIE_HTTPONLY: bool = True
    REMEMBER_COOKIE_DURATION: int = 3600


class DebugSettings(Settings):
    DEBUG: bool = True
    HOST: str = Field(default_factory=lambda: os.getenv("DEBUG_HOST", "127.0.0.1"))


CONFIG_MAP = {
    "Production": ProductionSettings,
    "Debug": DebugSettings,
}


@lru_cache
def get_settings():
    debug = os.getenv("DEBUG", "False") == "True"
    mode = "Debug" if debug else "Production"
    return CONFIG_MAP[mode]()
