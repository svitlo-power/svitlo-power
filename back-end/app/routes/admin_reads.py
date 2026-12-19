"""Shared helpers for the Phase 6.2a admin-read proxies (#217) and the
Phase 6.2b admin-mutation proxies (#218).

Each admin route checks its per-resource flag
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

With OIDC enabled, the incoming Identity token is exchanged for a
Processing-audience token before proxying. Mutations also forward the request
correlation id (`call_mutation`); Processing derives OIDC actors from the
verified token and retains the legacy actor header during migration. The
back-end continues to own SSE side-effects: the Processing owns the
document write and the snapshot rebuild (in-process since 6.2c, #225), the
back-end owns telling subscribers.
"""

import logging
import uuid
from typing import Any, Awaitable, Callable, TypeVar

from fastapi import HTTPException, Request

from app.clients import (
    ProcessingClientError,
    ProcessingIdentityExchangeError,
    ProcessingIdentityUnavailableError,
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
    except ProcessingIdentityUnavailableError as error:
        logger.warning("Processing %s identity exchange unavailable: %s", operation, error)
        raise HTTPException(
            status_code=503, detail="Identity Service is unavailable for token exchange"
        ) from error
    except ProcessingIdentityExchangeError as error:
        logger.warning(
            "Processing %s identity exchange answered %s: %s",
            operation,
            error.status,
            error.detail,
        )
        is_invalid_subject_token = error.error_code == "invalid_grant"
        raise HTTPException(
            status_code=401 if is_invalid_subject_token else 502,
            detail=(
                error.detail
                if is_invalid_subject_token
                else "Identity rejected the token exchange"
            ),
        ) from error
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


def actor_sub(claims: Any) -> str | None:
    """The acting admin's JWT `sub`, or None when the claims carry none.

    `jwt_required` always returns a dict, so a non-dict here means a caller
    passed the wrong thing: answer None (visibly empty in the audit trail)
    rather than stringifying an object into a plausible-looking actor.
    """
    if not isinstance(claims, dict):
        if claims:
            logger.warning(
                "actor_sub: expected dict claims, got %s; recording no actor",
                type(claims).__name__,
            )
        return None
    sub = claims.get("sub")
    if isinstance(sub, str) and sub:
        return sub
    if sub:
        logger.warning(
            "actor_sub: JWT sub is not a string (%s); recording no actor",
            type(sub).__name__,
        )
    return None


def request_id(request: Request | None) -> str:
    """Correlation id for the audit row: the inbound header, else a fresh uuid."""
    if request is not None:
        supplied = request.headers.get("x-request-id")
        if supplied:
            return supplied
    return str(uuid.uuid4())


async def call_mutation(
    settings: Settings,
    operation: str,
    claims: Any,
    request: Request | None,
    make_call: Callable[[Any], Awaitable[Any]],
) -> Any:
    """Runs one Processing mutation, forwarding actor + request id for audit.

    Same error mapping as {@link call_processing}; the only difference is the
    forwarded headers, which the Processing needs to attribute its audit row.
    """
    sub = actor_sub(claims)
    rid = request_id(request)
    return await call_processing(
        settings,
        operation,
        lambda client: make_call(_ActorClient(client, sub, rid)),
    )


class _ActorClient:
    """Wraps a ProcessingClient, injecting actor/request-id into writes."""

    def __init__(self, client: Any, sub: str | None, rid: str) -> None:
        self._client = client
        self._sub = sub
        self._rid = rid

    async def get(self, path: str, params: Any = None) -> Any:
        return await self._client.get(path, params=params)

    async def post(self, path: str, payload: Any) -> Any:
        return await self._client.post(
            path, payload, actor_sub=self._sub, request_id=self._rid
        )

    async def patch(self, path: str, payload: Any) -> Any:
        return await self._client.patch(
            path, payload, actor_sub=self._sub, request_id=self._rid
        )

    async def put(self, path: str, payload: Any) -> Any:
        return await self._client.put(
            path, payload, actor_sub=self._sub, request_id=self._rid
        )

    async def delete(self, path: str) -> Any:
        return await self._client.delete(
            path, actor_sub=self._sub, request_id=self._rid
        )


async def after_mutation(
    app: Any,
    *,
    public_event: str | None = None,
    private_event: str | None = None,
    refresh_reason: str | None = None,
    unconditional_public: bool = False,
) -> None:
    """Runs the back-end side-effects of a proxied mutation (#218).

    The Processing owns the document write and the snapshot rebuild; the
    back-end owns telling subscribers, exactly as the legacy services did:

    * a public/private SSE broadcast (public events only while a snapshot
      producer is active, mirroring `DashboardService._broadcast_if_enabled`,
      unless `unconditional_public` — the ext-data paths broadcast
      unconditionally in legacy);
    * the legacy in-process snapshot refresh while the legacy producer owns
      publishing (a no-op once Processing publishes; the Processing rebuild
      already happened in-process, #225).

    Best effort by design: a missing injector (a bare app in a test) or a
    failed broadcast must not fail a write that already landed — failing
    the request would invite a duplicate retry of a POST that succeeded.
    Failures log at error level with the attempted side-effects named, so
    a broken broadcast is alertable instead of silently dropping updates.
    """
    try:
        from app.state import get_injector
        from app.services.dashboard_snapshot.service import DashboardSnapshotService
        from shared.services.events.service import EventsService

        injector = get_injector(app)
        if injector is None:
            return

        if public_event is not None:
            producer_active = unconditional_public or feature_flags.is_enabled(
                FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH
            ) or feature_flags.is_enabled(FeatureFlag.PROCESSING_PUBLISH_ENABLED)
            if producer_active:
                await injector.get(EventsService).broadcast_public(public_event)

        if private_event is not None:
            await injector.get(EventsService).broadcast_private(private_event)

        if refresh_reason is not None:
            snapshot_service = injector.get(DashboardSnapshotService)
            if feature_flags.is_enabled(FeatureFlag.DASHBOARD_SNAPSHOT_PUBLISH):
                await snapshot_service.refresh_and_publish()
    except Exception as error:  # noqa: BLE001 - side-effects never fail the write
        logger.error(
            "Post-mutation side-effects failed "
            "(public_event=%s private_event=%s refresh_reason=%s): %s",
            public_event,
            private_event,
            refresh_reason,
            error,
        )
