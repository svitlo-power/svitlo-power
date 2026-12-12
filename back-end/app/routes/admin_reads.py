"""Shared helpers for the Phase 6.2a admin-read proxies (#217).

Each admin read route checks its per-resource flag
(`FEATURE_<RESOURCE>_VIA_PROCESSING`). When the flag is on, the request is
forwarded to the Processing's `/internal/v1` surface and the payload is
returned unchanged, so the admin UI cannot observe the cutover. When it is
off, the legacy MongoDB-backed service answers exactly as before — that is
the rollback: flip the flag, no deploy.

Processing failures surface as `502` (unavailable/timeout) or `503`
(unconfigured token), never as a silent fallback to MongoDB: a fallback
would hide a broken Processing behind stale-looking data and make the
cutover unverifiable. The one exception is a `null` body on a single-item
read, which the proxy translates to the legacy `404` where the legacy route
had one.
"""

import logging
from typing import Any, Awaitable, Callable, TypeVar

from fastapi import HTTPException

from app.clients import (
    ProcessingClientError,
    ProcessingNotConfiguredError,
    ProcessingResponseError,
    ProcessingTimeoutError,
    ProcessingUnauthorizedError,
    ProcessingUnavailableError,
    build_client,
)
from app.settings import Settings
from shared.features import FeatureFlag, feature_flags

logger = logging.getLogger(__name__)

T = TypeVar("T")


def via_processing(flag: FeatureFlag) -> bool:
    """Whether `flag` hands this resource's reads to the Processing."""
    return feature_flags.is_enabled(flag)


async def call_processing(
    settings: Settings,
    operation: str,
    make_call: Callable[[Any], Awaitable[Any]],
) -> Any:
    """Runs one Processing call, mapping client errors to HTTP errors.

    `make_call` receives the client so GET/POST stay one-liners at the call
    site. The client is always closed.
    """
    client = build_client(settings)
    try:
        return await make_call(client)
    except ProcessingNotConfiguredError as error:
        logger.warning("Processing %s not configured: %s", operation, error)
        raise HTTPException(
            status_code=503, detail="Processing is not configured"
        ) from error
    except ProcessingUnauthorizedError as error:
        logger.warning("Processing %s unauthorized: %s", operation, error)
        raise HTTPException(
            status_code=502, detail="Processing rejected the internal token"
        ) from error
    except ProcessingTimeoutError as error:
        logger.warning("Processing %s timed out: %s", operation, error)
        raise HTTPException(
            status_code=502, detail="Processing timed out"
        ) from error
    except ProcessingUnavailableError as error:
        logger.warning("Processing %s unavailable: %s", operation, error)
        raise HTTPException(
            status_code=502, detail="Processing is unavailable"
        ) from error
    except ProcessingResponseError as error:
        # A Processing 404/400 is a domain answer, not a transport failure:
        # pass its status through so the admin UI sees the same code the
        # legacy route would have produced. The detail is the upstream
        # message extracted from the Processing error body, matching the
        # legacy `detail` string.
        logger.warning(
            "Processing %s answered %s: %s", operation, error.status, error
        )
        raise HTTPException(
            status_code=error.status or 502, detail=error.detail or str(error)
        ) from error
    except ProcessingClientError as error:
        logger.warning("Processing %s failed: %s", operation, error)
        raise HTTPException(
            status_code=502, detail="Processing request failed"
        ) from error
    finally:
        await client.close()


async def get_or_404(
    settings: Settings,
    operation: str,
    path: str,
    not_found_detail: str,
    params: dict | None = None,
) -> Any:
    """GETs a single-item Processing route; `null` becomes the legacy 404."""
    result = await call_processing(
        settings, operation, lambda client: client.get(path, params=params)
    )
    if result is None:
        raise HTTPException(status_code=404, detail=not_found_detail)
    return result


async def legacy_or_processing(
    flag: FeatureFlag,
    settings: Settings,
    operation: str,
    legacy: Callable[[], Awaitable[T]],
    processing: Callable[[Any], Awaitable[T]],
) -> T:
    """Runs `legacy` when the flag is off, `processing(client)` when it is on."""
    if not via_processing(flag):
        return await legacy()
    return await call_processing(settings, operation, processing)
