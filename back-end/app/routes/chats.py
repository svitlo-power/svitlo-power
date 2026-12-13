from fastapi import FastAPI, Depends, Request
from fastapi_injector import Injected
from app.models.api import ChatIdRequest
from app.services import ChatsService
from app.settings import Settings
from app.routes.admin_reads import (
    after_mutation,
    call_mutation,
    call_processing,
    via_processing,
)
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag


def register(app: FastAPI):

    @app.post("/api/chats/allowedChats")
    async def get_chats(
        _ = Depends(jwt_required),
        chats_service = Injected(ChatsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.CHATS_VIA_PROCESSING):
            return await call_processing(
                settings,
                "chats.allowed",
                lambda client: client.get("/internal/v1/allowed-chats"),
            )
        return await chats_service.get_chats()

    @app.post("/api/chats/chatRequests")
    async def get_chat_requests(
        _ = Depends(jwt_required),
        chats_service = Injected(ChatsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.CHATS_VIA_PROCESSING):
            return await call_processing(
                settings,
                "chats.requests",
                lambda client: client.get("/internal/v1/chat-requests"),
            )
        return await chats_service.get_chat_requests()

    @app.patch("/api/chats/approve")
    async def approve_chat_request(
        body: ChatIdRequest,
        request: Request,
        claims = Depends(jwt_required),
        chats_service = Injected(ChatsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.CHATS_VIA_PROCESSING):
            await call_mutation(
                settings,
                "chats.approve",
                claims,
                request,
                lambda client: client.patch(
                    f"/internal/v1/chat-requests/{body.id}",
                    {"state": "approved"},
                ),
            )
            await after_mutation(request.app, private_event="chats_updated")
            return {"ok": True}
        await chats_service.approve_chat_request(body)
        return {"ok": True}

    @app.patch("/api/chats/reject")
    async def reject_chat_request(
        body: ChatIdRequest,
        request: Request,
        claims = Depends(jwt_required),
        chats_service = Injected(ChatsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.CHATS_VIA_PROCESSING):
            await call_mutation(
                settings,
                "chats.reject",
                claims,
                request,
                lambda client: client.patch(
                    f"/internal/v1/chat-requests/{body.id}",
                    {"state": "rejected"},
                ),
            )
            await after_mutation(request.app, private_event="chats_updated")
            return {"ok": True}
        await chats_service.reject_chat_request(body)
        return {"ok": True}

    @app.patch("/api/chats/disallow")
    async def disallow_chat(
        body: ChatIdRequest,
        request: Request,
        claims = Depends(jwt_required),
        chats_service = Injected(ChatsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.CHATS_VIA_PROCESSING):
            # Legacy disallow deletes the allowed row and recreates a
            # pending request; DELETE /allowed-chats/{id} does exactly that.
            await call_mutation(
                settings,
                "chats.disallow",
                claims,
                request,
                lambda client: client.delete(
                    f"/internal/v1/allowed-chats/{body.id}"
                ),
            )
            await after_mutation(request.app, private_event="chats_updated")
            return {"ok": True}
        await chats_service.disallow_chat(body)
        return {"ok": True}
