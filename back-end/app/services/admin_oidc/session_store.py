"""Redis-backed server-side storage for Admin BFF OIDC sessions and flow state."""

from __future__ import annotations

from functools import lru_cache
from typing import Protocol

import redis.asyncio as redis


class AdminOidcStore(Protocol):
    async def get(self, key: str) -> str | None: ...

    async def set(self, key: str, value: str, ttl_seconds: int) -> None: ...

    async def set_if_exists(
        self, key: str, value: str, ttl_seconds: int
    ) -> bool: ...

    async def set_if_absent(
        self, key: str, value: str, ttl_seconds: int
    ) -> bool: ...

    async def delete(self, key: str) -> None: ...


class RedisAdminOidcStore:
    def __init__(self, redis_uri: str) -> None:
        self._client = redis.from_url(redis_uri, decode_responses=True)

    async def get(self, key: str) -> str | None:
        return await self._client.get(key)

    async def set(self, key: str, value: str, ttl_seconds: int) -> None:
        await self._client.set(key, value, ex=ttl_seconds)

    async def set_if_exists(
        self, key: str, value: str, ttl_seconds: int
    ) -> bool:
        result = await self._client.set(
            key, value, ex=ttl_seconds, xx=True
        )
        return bool(result)

    async def set_if_absent(
        self, key: str, value: str, ttl_seconds: int
    ) -> bool:
        result = await self._client.set(
            key, value, ex=ttl_seconds, nx=True
        )
        return bool(result)

    async def delete(self, key: str) -> None:
        await self._client.delete(key)


@lru_cache(maxsize=8)
def _redis_store(redis_uri: str) -> AdminOidcStore:
    return RedisAdminOidcStore(redis_uri)


def build_store(redis_uri: str) -> AdminOidcStore:
    return _redis_store(redis_uri)
