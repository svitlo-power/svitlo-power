"""Clients for the internal service-to-service APIs."""

from .identity import (
    IdentityClient,
    IdentityClientConfig,
    IdentityClientError,
    IdentityNotConfiguredError,
    IdentityResponseError,
    IdentityTimeoutError,
    IdentityTransportError,
)
from .processing import (
    ProcessingClient,
    ProcessingClientConfig,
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

__all__ = [
    "IdentityClient",
    "IdentityClientConfig",
    "IdentityClientError",
    "IdentityNotConfiguredError",
    "IdentityResponseError",
    "IdentityTimeoutError",
    "IdentityTransportError",
    "ProcessingClient",
    "ProcessingClientConfig",
    "ProcessingClientError",
    "ProcessingIdentityExchangeError",
    "ProcessingIdentityUnavailableError",
    "ProcessingNotConfiguredError",
    "ProcessingResponseError",
    "ProcessingTimeoutError",
    "ProcessingUnauthorizedError",
    "ProcessingUnavailableError",
    "build_client",
]