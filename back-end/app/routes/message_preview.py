"""Message preview proxy (Phase 6.1).

`POST /api/messages/getPreview` is served by the legacy Jinja2 generator. When
`FEATURE_MESSAGE_PREVIEW_PROCESSING` is on, the Processor serves it instead: the
request is forwarded to `POST /internal/v1/messages/preview` and the response is
returned unchanged, so the admin UI cannot observe the switch.

The flag gates this route only. The legacy generator is request-driven and has
no job to disable, so a flag flip is a complete rollback with no deploy.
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
        if not feature_flags.is_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING):
            # Flag off: the Python generator serves the request, exactly as
            # before this proxy existed.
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