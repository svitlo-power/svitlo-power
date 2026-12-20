"""Server-side session management for the Admin BFF OIDC flow.

Sessions are stored in Redis and keyed by a random session id. The session
cookie is host-only, Secure, HttpOnly, and scoped to the admin host. The SPA
never sees OAuth tokens; it calls same-origin BFF endpoints using the session
cookie, and the BFF forwards authorized API requests with the user's token.
"""

from __future__ import annotations

import secrets
import time
from dataclasses import dataclass, field
from typing import Any

from redis.asyncio import Redis

from app.settings import Settings

SESSION_PREFIX = "admin:session:"


@dataclass
class SessionData:
    """Server-side session payload."""

    access_token: str | None = None
    refresh_token: str | None = None
    user_name: str | None = None
    user_id: str | None = None
    csrf_token: str | None = None
    created_at: float = field(default_factory=time.time)
    last_accessed: float = field(default_factory=time.time)


class SessionService:
    """Redis-backed session store for the Admin BFF."""

    def __init__(
        self,
        settings: Settings,
        redis: Redis | None = None,
    ) -> None:
        self._settings = settings
        self._redis = redis
        self._owns_redis = redis is None
        self._ttl = int(getattr(settings, "ADMIN_SESSION_TTL_SECONDS", 1209600))

    async def _get_redis(self) -> Redis:
        if self._redis is None:
            self._redis = Redis.from_url(
                str(self._settings.REDIS_URI),
                decode_responses=True,
            )
            self._owns_redis = True
        return self._redis

    async def close(self) -> None:
        if self._owns_redis and self._redis is not None:
            await self._redis.close()
            self._redis = None

    def _key(self, session_id: str) -> str:
        return f"{SESSION_PREFIX}{session_id}"

    @staticmethod
    def generate_session_id() -> str:
        return secrets.token_urlsafe(32)

    async def create(self, data: SessionData) -> str:
        """Create a new session and return its id."""
        session_id = self.generate_session_id()
        redis = await self._get_redis()
        await redis.setex(
            self._key(session_id),
            self._ttl,
            self._serialize(data),
        )
        return session_id

    async def get(self, session_id: str) -> SessionData | None:
        """Fetch a session by id, refreshing its last_accessed timestamp."""
        redis = await self._get_redis()
        raw = await redis.get(self._key(session_id))
        if raw is None:
            return None
        data = self._deserialize(raw)
        data.last_accessed = time.time()
        await redis.expire(self._key(session_id), self._ttl)
        return data

    async def update(self, session_id: str, data: SessionData) -> None:
        """Replace session payload, preserving TTL."""
        redis = await self._get_redis()
        await redis.setex(
            self._key(session_id),
            self._ttl,
            data.__repr__(),
        )

    async def delete(self, session_id: str) -> None:
        """Delete a session."""
        redis = await self._get_redis()
        await redis.delete(self._key(session_id))

    @staticmethod
    def _serialize(data: SessionData) -> str:
        import json

        return json.dumps(
            {
                "access_token": data.access_token,
                "refresh_token": data.refresh_token,
                "user_name": data.user_name,
                "user_id": data.user_id,
                "csrf_token": data.csrf_token,
                "created_at": data.created_at,
                "last_accessed": data.last_accessed,
            }
        )

    @staticmethod
    def _deserialize(raw: str) -> SessionData:
        import json

        payload = json.loads(raw)
        return SessionData(
            access_token=payload.get("access_token"),
            refresh_token=payload.get("refresh_token"),
            user_name=payload.get("user_name"),
            user_id=payload.get("user_id"),
            csrf_token=payload.get("csrf_token"),
            created_at=payload.get("created_at", time.time()),
            last_accessed=payload.get("last_accessed", time.time()),
        )
