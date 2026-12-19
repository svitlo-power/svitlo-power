"""Error mapping for Identity Service calls made during the Python transition."""

import logging
from typing import Any, Awaitable, Callable, TypeVar

from fastapi import HTTPException

from app.clients.identity import (
    IdentityClientError,
    IdentityNotConfiguredError,
    IdentityResponseError,
    IdentityTimeoutError,
    IdentityTransportError,
    build_client,
)
from app.settings import Settings

logger = logging.getLogger(__name__)
T = TypeVar("T")


async def call_identity(
    settings: Settings,
    operation: str,
    make_call: Callable[[Any], Awaitable[T]],
) -> T:
    """Call Identity with explicit upstream/domain error mapping."""
    client = None
    try:
        client = build_client(settings)
        return await make_call(client)
    except IdentityNotConfiguredError as error:
        logger.warning("Identity %s is not configured: %s", operation, error)
        raise HTTPException(
            status_code=503, detail="Identity Service is not configured"
        ) from error
    except IdentityResponseError as error:
        logger.warning(
            "Identity %s answered %s: %s", operation, error.status, error.detail
        )
        if error.status in (400, 404, 409, 503):
            raise HTTPException(
                status_code=error.status, detail=error.detail
            ) from error
        raise HTTPException(
            status_code=502, detail="Identity Service request failed"
        ) from error
    except IdentityTimeoutError as error:
        logger.warning("Identity %s timed out: %s", operation, error)
        raise HTTPException(status_code=502, detail="Identity Service timed out") from error
    except IdentityTransportError as error:
        logger.warning("Identity %s failed: %s", operation, error)
        raise HTTPException(
            status_code=502, detail="Identity Service is unavailable"
        ) from error
    except IdentityClientError as error:
        logger.warning("Identity %s failed: %s", operation, error)
        raise HTTPException(
            status_code=502, detail="Identity Service request failed"
        ) from error
    finally:
        if client is not None:
            await client.close()
