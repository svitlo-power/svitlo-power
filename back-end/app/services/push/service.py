import logging
from beanie import PydanticObjectId
from injector import inject

from shared.features import feature_flags, FeatureFlag
from shared.services.push import PushDevicesService
from app.clients import build_client
from app.repositories import IPushDevicesRepository, IPushTopicsRepository
from app.settings import Settings
from app.models.api import (
    PushDeviceResponse,
    PushSendResult,
    PushTopicAdminResponse,
)
from .fcm_sender import FcmSender, PushMessage


logger = logging.getLogger(__name__)


@inject
class PushService(PushDevicesService):
    def __init__(
        self,
        devices: IPushDevicesRepository,
        topics: IPushTopicsRepository,
        sender: FcmSender,
        settings: Settings = None,
    ):
        super().__init__(devices, topics)
        self._sender = sender
        self._settings = settings


    async def delete_device(self, device_id: PydanticObjectId) -> bool:
        return await self._devices.delete_device_by_id(device_id)


    async def get_all_devices(self) -> list[PushDeviceResponse]:
        devices = await self._devices.get_all_devices()
        return [PushDeviceResponse.model_validate(d) for d in devices]


    async def _delete_invalid_token_devices(self, invalid_tokens: list[str]) -> int:
        """Purges devices with FCM-rejected tokens.

        Behind `PUSH_DEVICES_VIA_PROCESSING` the purge is a Processing
        write; a failure falls back to the local delete so dead devices do
        not accumulate — cleanup must never fail the send result.
        """
        if self._settings is not None and feature_flags.is_enabled(
            FeatureFlag.PUSH_DEVICES_VIA_PROCESSING
        ):
            client = build_client(self._settings)
            try:
                result = await client.post(
                    "/internal/v1/push-devices/invalid-tokens",
                    {"tokens": invalid_tokens},
                )
                return int((result or {}).get("removed", 0))
            except Exception as e:
                logger.error(
                    f"Processing invalid-token purge failed: {e}; "
                    "falling back to the local delete"
                )
            finally:
                await client.close()
        return await self._devices.delete_devices(invalid_tokens)


    async def send_to_tokens(self, tokens: list[str], message: PushMessage) -> PushSendResult:
        result = await self._sender.send(tokens, message)

        removed = await self._delete_invalid_token_devices(result.invalid_tokens)
        if removed:
            logger.info(f"Removed {removed} unregistered push devices")

        return PushSendResult(
            success_count   = result.success_count,
            failure_count   = result.failure_count,
            removed_count   = removed,
        )


    async def send_to_device(self, device_id: PydanticObjectId, message: PushMessage) -> PushSendResult | None:
        device = await self._devices.get_device_by_id(device_id)
        if not device:
            return None
        return await self.send_to_tokens([device.token], message)


    async def send_to_all(self, message: PushMessage) -> PushSendResult:
        tokens = await self._devices.get_enabled_tokens()
        return await self.send_to_tokens(tokens, message)


    async def send_to_topic(self, key: str, message: PushMessage) -> PushSendResult | None:
        """Sends to devices subscribed to the topic; nothing is sent while the topic is turned off."""
        topic = await self._topics.get_topic(key)
        if not topic:
            return None
        if not topic.enabled:
            return PushSendResult(success_count=0, failure_count=0, removed_count=0)

        tokens = await self._devices.get_topic_tokens(key)
        message.data = { **message.data, "topic": key }
        return await self.send_to_tokens(tokens, message)


    # -------------------------
    # Topics
    # -------------------------

    async def get_all_topics(self) -> list[PushTopicAdminResponse]:
        topics = await self._topics.get_all_topics()
        return [
            PushTopicAdminResponse(
                key         = t.key,
                name        = t.name.root,
                description = t.description.root,
                enabled     = t.enabled,
                order       = t.order,
                subscribers = await self._devices.count_topic_devices(t.key),
            )
            for t in topics
        ]


    async def set_topic_state(self, key: str, enabled: bool) -> bool:
        return await self._topics.set_enabled(key, enabled)
