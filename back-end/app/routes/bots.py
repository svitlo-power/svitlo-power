from beanie import PydanticObjectId
from fastapi import FastAPI, Depends, HTTPException, Request
from fastapi_injector import Injected
from typing import List

from app.models.api import BotResponse, CreateBotRequest, UpdateBotRequest
from app.services import BotsService
from app.settings import Settings
from app.routes.admin_reads import call_mutation, call_processing, via_processing
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag


def register(app: FastAPI):

    @app.get("/api/bots", response_model=List[BotResponse])
    async def get_bots(
        _ = Depends(jwt_required),
        bots_service = Injected(BotsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.BOTS_VIA_PROCESSING):
            return await call_processing(
                settings,
                "bots.list",
                lambda client: client.get("/internal/v1/bots"),
            )
        return await bots_service.get_bots()


    @app.post("/api/bots")
    async def create_bot(
        body: CreateBotRequest,
        request: Request,
        claims = Depends(jwt_required),
        bots_service = Injected(BotsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.BOTS_VIA_PROCESSING):
            # The Processing creates the bot, audits it (token redacted) and
            # (un)registers the Telegram webhook as part of the mutation.
            return await call_mutation(
                settings,
                "bots.create",
                claims,
                request,
                lambda client: client.post(
                    "/internal/v1/bots",
                    {
                        "token": body.token,
                        "enabled": body.enabled,
                        "hookEnabled": body.hook_enabled,
                    },
                ),
            )
        bot = await bots_service.create_bot(body)
        return { "success": True, "id": str(bot.id) }


    @app.put("/api/bots/{bot_id}")
    async def update_bot(
        bot_id: PydanticObjectId,
        body: UpdateBotRequest,
        request: Request,
        claims = Depends(jwt_required),
        bots_service = Injected(BotsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.BOTS_VIA_PROCESSING):
            return await call_mutation(
                settings,
                "bots.update",
                claims,
                request,
                lambda client: client.put(
                    f"/internal/v1/bots/{bot_id}",
                    {
                        "enabled": body.enabled,
                        "hookEnabled": body.hook_enabled,
                    },
                ),
            )
        await bots_service.update_bot(bot_id, body)
        return { "success": True, "id": str(bot_id) }


    @app.delete("/api/bots/{bot_id}")
    async def delete_bot(
        bot_id: PydanticObjectId,
        request: Request,
        claims = Depends(jwt_required),
        bots_service = Injected(BotsService),
        settings = Injected(Settings),
    ):
        # New in Phase 6.2b (#218): no legacy delete route existed. Behind
        # the flag the Processing deletes and unregisters the webhook; with
        # the flag off there is no legacy path, so it answers 404.
        if via_processing(FeatureFlag.BOTS_VIA_PROCESSING):
            return await call_mutation(
                settings,
                "bots.delete",
                claims,
                request,
                lambda client: client.delete(f"/internal/v1/bots/{bot_id}"),
            )
        raise HTTPException(status_code=404, detail=f"Bot {bot_id} not found")
