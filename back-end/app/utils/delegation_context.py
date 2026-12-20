from contextvars import ContextVar


oidc_subject_token: ContextVar[str | None] = ContextVar(
    "oidc_subject_token", default=None
)
