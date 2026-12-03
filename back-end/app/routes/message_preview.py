"""Message preview proxy (Phase 6.1).

`POST /api/messages/getPreview` is served by the legacy Jinja2 generator. When
`FEATURE_MESSAGE_PREVIEW_PROCESSING` is on, the Processor serves it instead: the
request is forwarded to `POST /internal/v1/messages/preview` and the response is
returned unchanged, so the admin UI cannot observe the switch.

Routing is **per message**, not per request:

- The admin UI sends `migrated` for the content it is authoring. It sets
  `true` for a legacy message it is rewriting, which the stored flag cannot
  express: the message is not migrated until it is saved error-free, but its
  preview must already render as JavaScript. That declaration wins.
- Without it, a stored message is rendered by the engine its content is
  written in. A legacy message is still Jinja2, so the Processor would fail on
  it with a `SyntaxError`; only a migrated one is JavaScript.
- An unsaved draft has no stored content to consult, so it follows the flag.

That makes the flag a rollout control rather than the delivery gate: flipping it
moves new and migrated content to the Processor without breaking the legacy
messages that have not been rewritten yet.
"""

import logging

from fastapi import FastAPI, HTTPException
from fastapi_injector import Injected

from app.clients import ProcessingClient, build_client
from app.models.api import MessagePreviewRequest
from app.services import MessagesService
from app.settings import Settings
from shared.features import FeatureFlag, feature_flags

logger = logging.getLogger(__name__)


def register(app: FastAPI):
    @app.post("/api/messages/getPreview")
    async def get_message_preview(
        body: MessagePreviewRequest,
        settings = Injected(Settings),
        messages = Injected(MessagesService),
    ):
        # An explicit declaration from the sender wins over the flag: the admin
        # UI sets it for a legacy message it is rewriting, which the stored
        # `migrated` flag cannot express (the message is not migrated until it
        # is saved error-free, but its preview must already render as
        # JavaScript). Without a declaration the flag and the stored message
        # decide.
        use_processing = (
            body.migrated
            if body.migrated is not None
            else feature_flags.is_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING)
        )
        if use_processing and body.migrated is None and body.id is not None:
            # A legacy message is still written in Jinja2, and only a migrated
            # one is JavaScript. An unsaved draft follows the flag.
            use_processing = await messages.is_migrated(body.id)

        if not use_processing:
            # Flag off, or a legacy message: the Python generator serves the
            # request, exactly as before this proxy existed.
            try:
                return await messages.get_message_preview(body)
            except Exception as e:
                raise HTTPException(status_code=500, detail=str(e))

        client: ProcessingClient = build_client(settings)
        try:
            # `exclude_none` keeps the legacy envelope: `shouldSendTemplate`
            # and `templateMacros` are omitted rather than sent as null, which
            # is what the Processor's optional fields expect.
            payload = body.model_dump(
                by_alias=True,
                exclude_none=True,
                mode="json",
            )
            return await client.post("/internal/v1/messages/preview", payload)
        except Exception as e:
            # A Processor failure is reported to the admin as a render failure,
            # never as `success: false`: the legacy route raised a 500 too.
            logger.warning("Processing message preview failed: %s", e)
            raise HTTPException(status_code=500, detail=str(e))
        finally:
            await client.close()