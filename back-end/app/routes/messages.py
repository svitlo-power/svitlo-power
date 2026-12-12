import logging
from typing import List
from beanie import PydanticObjectId
from fastapi import FastAPI, Depends, HTTPException, Body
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
from app.routes.admin_reads import call_processing, get_or_404, via_processing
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
        _ = Depends(jwt_required),
        messages = Injected(MessagesService),
    ):
        await messages.save_state(message_id, body.enabled)
        return { 'success': True, 'id': str(message_id) }


    @app.post("/api/messages")
    async def create_message(
        body: MessageCreateRequest,
        _ = Depends(jwt_required),
        messages = Injected(MessagesService),
    ):
        return await messages.create_message(body)


    @app.put("/api/messages/{message_id}")
    async def update_message(
        message_id: PydanticObjectId,
        body: MessageUpdateRequest,
        _ = Depends(jwt_required),
        messages = Injected(MessagesService),
    ):
        return await messages.update_message(message_id, body)
