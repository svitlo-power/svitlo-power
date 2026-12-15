import logging
from typing import List
from beanie import PydanticObjectId
from fastapi import FastAPI, Depends, HTTPException, Body, Request
from fastapi_injector import Injected

from app.models.api import (
    MessageListResponseModel,
    MessageEditResponseModel,
    MessageUpdateRequest,
    MessageCreateRequest,
    SaveMessageStateRequest,
)
from app.services import (
    MessagesService,
    TelegramService,
)
from app.settings import Settings
from app.routes.admin_reads import (
    after_mutation,
    call_mutation,
    call_processing,
    get_or_404,
    via_processing,
)
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag


logger = logging.getLogger(__name__)


def register(app: FastAPI):

    def _get_channel_name(telegram: TelegramService, channel_id: str, bot_id: str):
        try:
            chat_info = telegram.get_chat_info(channel_id, bot_id)
            return chat_info.title
        except Exception as e:
            logger.error(f'Cannot get channel info for channel {channel_id}: {str(e)}')
            return 'Invalid channel identifier'


    @app.get("/api/messages/messages")
    async def get_messages(
        _ = Depends(jwt_required),
        messages = Injected(MessagesService),
        settings = Injected(Settings),
    ) -> List[MessageListResponseModel]:
        if via_processing(FeatureFlag.MESSAGES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "messages.list",
                lambda client: client.get("/internal/v1/messages"),
            )
        return await messages.get_messages(all=True)


    @app.post("/api/messages/getChannel")
    async def get_channel(
        channel_id: str = Body(..., alias="channelId"),
        bot_id: PydanticObjectId = Body(..., alias="botId"),
        _ = Depends(jwt_required),
        telegram = Injected(TelegramService),
        settings = Injected(Settings),
    ):
        if not channel_id or not bot_id:
            raise HTTPException(status_code=400, detail="channelId and botId should be specified")
        if via_processing(FeatureFlag.MESSAGES_VIA_PROCESSING):
            result = await call_processing(
                settings,
                "messages.getChannel",
                lambda client: client.post(
                    "/internal/v1/messages/get-channel",
                    {"channelId": channel_id, "botId": str(bot_id)},
                ),
            )
            return { 'success': True, 'channelName': result["channelName"] }
        channel_name = _get_channel_name(telegram, channel_id, bot_id)
        return { 'success': True, 'channelName': channel_name }


    @app.get("/api/messages/message/{message_id}")
    async def get_message(
        message_id: PydanticObjectId,
        _ = Depends(jwt_required),
        messages = Injected(MessagesService),
        settings = Injected(Settings),
    ) -> MessageEditResponseModel:
        if via_processing(FeatureFlag.MESSAGES_VIA_PROCESSING):
            return await get_or_404(
                settings,
                "messages.get",
                f"/internal/v1/messages/{message_id}",
                "Message not found",
            )
        return await messages.get_message(message_id)


    @app.patch("/api/messages/{message_id}/state")
    async def save_message_state(
        message_id: PydanticObjectId,
        body: SaveMessageStateRequest,
        request: Request,
        claims = Depends(jwt_required),
        messages = Injected(MessagesService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.MESSAGES_VIA_PROCESSING):
            result = await call_mutation(
                settings,
                "messages.saveState",
                claims,
                request,
                lambda client: client.patch(
                    f"/internal/v1/messages/{message_id}/state",
                    {"enabled": body.enabled},
                ),
            )
            await after_mutation(request.app, private_event="messages_updated")
            return result
        await messages.save_state(message_id, body.enabled)
        return { 'success': True, 'id': str(message_id) }


    @app.post("/api/messages")
    async def create_message(
        body: MessageCreateRequest,
        request: Request,
        claims = Depends(jwt_required),
        messages = Injected(MessagesService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.MESSAGES_VIA_PROCESSING):
            # The Processing recomputes `migrated` from an error-free
            # preview and audits the create; the broadcast stays here.
            # Explicit keys: a future legacy field must not leak into the
            # internal contract (the DTO forbids non-whitelisted keys).
            dump = body.model_dump(by_alias=True, mode="json")
            payload = {
                key: dump[key]
                for key in (
                    "name", "channelId", "stations", "botId", "templateMacros",
                    "messageTemplate", "shouldSendTemplate", "timeoutTemplate",
                    "enabled", "language",
                )
            }
            result = await call_mutation(
                settings,
                "messages.create",
                claims,
                request,
                lambda client: client.post("/internal/v1/messages", payload),
            )
            await after_mutation(request.app, private_event="messages_updated")
            return result
        return await messages.create_message(body)


    @app.put("/api/messages/{message_id}")
    async def update_message(
        message_id: PydanticObjectId,
        body: MessageUpdateRequest,
        request: Request,
        claims = Depends(jwt_required),
        messages = Injected(MessagesService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.MESSAGES_VIA_PROCESSING):
            dump = body.model_dump(by_alias=True, mode="json")
            payload = {
                key: dump[key]
                for key in (
                    "name", "channelId", "stations", "botId", "templateMacros",
                    "messageTemplate", "shouldSendTemplate", "timeoutTemplate",
                    "enabled", "language",
                )
            }
            result = await call_mutation(
                settings,
                "messages.update",
                claims,
                request,
                lambda client: client.put(
                    f"/internal/v1/messages/{message_id}", payload
                ),
            )
            await after_mutation(request.app, private_event="messages_updated")
            return result
        return await messages.update_message(message_id, body)


    @app.delete("/api/messages/{message_id}")
    async def delete_message(
        message_id: PydanticObjectId,
        request: Request,
        claims = Depends(jwt_required),
        messages = Injected(MessagesService),
        settings = Injected(Settings),
    ):
        # New in Phase 6.2b (#218): no legacy delete route existed. Behind
        # the flag the Processing deletes; with it off there is no legacy
        # path, so it answers 404.
        if via_processing(FeatureFlag.MESSAGES_VIA_PROCESSING):
            result = await call_mutation(
                settings,
                "messages.delete",
                claims,
                request,
                lambda client: client.delete(
                    f"/internal/v1/messages/{message_id}"
                ),
            )
            await after_mutation(request.app, private_event="messages_updated")
            return result
        raise HTTPException(status_code=404, detail=f"Message {message_id} not found")
