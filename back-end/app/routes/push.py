import logging
from typing import List
from beanie import PydanticObjectId
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi_injector import Injected

from app.models.api import (
    PushDeviceRegisterRequest,
    PushDeviceTokenRequest,
    PushDeviceSubscriptionsRequest,
    PushDeviceResponse,
    PushTestRequest,
    PushSendResult,
    PushTopicResponse,
    PushTopicAdminResponse,
    PushTopicStateRequest,
)
from app.services import PushService, PushMessage
from app.settings import Settings
from app.routes.admin_reads import call_mutation, call_processing, via_processing
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag


logger = logging.getLogger(__name__)


def register(app: FastAPI):

    # -------------------------
    # Public (anonymous app devices)
    # -------------------------

    @app.post("/api/push/devices")
    async def register_device(
        body: PushDeviceRegisterRequest,
        push = Injected(PushService),
        settings = Injected(Settings),
    ) -> PushDeviceResponse:
        if via_processing(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "pushDevices.register",
                lambda client: client.post(
                    "/internal/v1/push-devices/register",
                    body.model_dump(by_alias=True, mode="json"),
                ),
            )
        return await push.register_device(body)


    @app.post("/api/push/devices/current")
    async def get_device(
        body: PushDeviceTokenRequest,
        push = Injected(PushService),
        settings = Injected(Settings),
    ) -> PushDeviceResponse:
        if via_processing(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "pushDevices.current",
                lambda client: client.post(
                    "/internal/v1/push-devices/current", {"token": body.token}
                ),
            )
        device = await push.get_device(body.token)
        if not device:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device not registered")
        return device


    @app.post("/api/push/devices/subscriptions")
    async def update_subscriptions(
        body: PushDeviceSubscriptionsRequest,
        push = Injected(PushService),
        settings = Injected(Settings),
    ) -> PushDeviceResponse:
        if via_processing(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "pushDevices.subscriptions",
                lambda client: client.post(
                    "/internal/v1/push-devices/subscriptions",
                    body.model_dump(by_alias=True, mode="json"),
                ),
            )
        device = await push.update_subscriptions(body)
        if not device:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device not registered")
        return device


    @app.post("/api/push/devices/unregister")
    async def unregister_device(
        body: PushDeviceTokenRequest,
        push = Injected(PushService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "pushDevices.unregister",
                lambda client: client.post(
                    "/internal/v1/push-devices/unregister", {"token": body.token}
                ),
            )
        await push.unregister_device(body.token)
        return { 'success': True }


    @app.get("/api/push/topics")
    async def get_topics(
        push = Injected(PushService),
        settings = Injected(Settings),
    ) -> List[PushTopicResponse]:
        if via_processing(FeatureFlag.PUSH_TOPICS_VIA_PROCESSING):
            return await call_processing(
                settings,
                "pushTopics.enabled",
                lambda client: client.get("/internal/v1/push-topics/enabled"),
            )
        return await push.get_enabled_topics()


    # -------------------------
    # Admin
    # -------------------------

    @app.get("/api/push/topics/all")
    async def get_all_topics(
        _ = Depends(jwt_required),
        push = Injected(PushService),
        settings = Injected(Settings),
    ) -> List[PushTopicAdminResponse]:
        if via_processing(FeatureFlag.PUSH_TOPICS_VIA_PROCESSING):
            # Both topic reads (public enabled list above and this admin
            # list) proxy to Processing behind the same flag.
            return await call_processing(
                settings,
                "pushTopics.list",
                lambda client: client.get("/internal/v1/push-topics"),
            )
        return await push.get_all_topics()


    @app.patch("/api/push/topics/{key}/state")
    async def set_topic_state(
        key: str,
        body: PushTopicStateRequest,
        request: Request,
        claims = Depends(jwt_required),
        push = Injected(PushService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.PUSH_TOPICS_VIA_PROCESSING):
            result = await call_mutation(
                settings,
                "pushTopics.setState",
                claims,
                request,
                lambda client: client.patch(
                    f"/internal/v1/push-topics/{key}",
                    {"enabled": body.enabled},
                ),
            )
            # The Processing answers {success, id}; the legacy envelope
            # carries the topic key instead.
            return { 'success': result["success"], 'key': key }
        if not await push.set_topic_state(key, body.enabled):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Topic not found")
        return { 'success': True, 'key': key }


    @app.get("/api/push/devices")
    async def get_devices(
        _ = Depends(jwt_required),
        push = Injected(PushService),
        settings = Injected(Settings),
    ) -> List[PushDeviceResponse]:
        if via_processing(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "pushDevices.list",
                lambda client: client.get("/internal/v1/push-devices"),
            )
        return await push.get_all_devices()


    @app.delete("/api/push/devices/{device_id}")
    async def delete_device(
        device_id: PydanticObjectId,
        request: Request = None,
        claims = Depends(jwt_required),
        push = Injected(PushService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.PUSH_DEVICES_VIA_PROCESSING):
            await call_mutation(
                settings,
                "pushDevices.delete",
                claims,
                request,
                lambda client: client.delete(
                    f"/internal/v1/push-devices/{device_id}"
                ),
            )
            return { 'success': True }

        if not await push.delete_device(device_id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device not found")
        return { 'success': True }


    @app.post("/api/push/test")
    async def send_test(
        body: PushTestRequest,
        _ = Depends(jwt_required),
        push = Injected(PushService),
    ) -> PushSendResult:
        data = { "route": body.route } if body.route else {}
        message = PushMessage(title=body.title, body=body.body, data=data)

        try:
            if body.topic:
                result = await push.send_to_topic(body.topic, message)
                if not result:
                    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Topic not found")
                return result
            if body.device_id:
                result = await push.send_to_device(body.device_id, message)
                if not result:
                    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device not found")
                return result
            return await push.send_to_all(message)
        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error sending test push: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )
