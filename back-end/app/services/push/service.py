import logging
from beanie import PydanticObjectId
from injector import inject
from pymongo.errors import DuplicateKeyError

from shared.features import feature_flags, FeatureFlag
from shared.models.localizable_value import LocalizableValue
from shared.models.push_topic import PushTopic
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
from .topics import DEFAULT_TOPICS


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
            # build_client inside the try: it raises ProcessingNotConfigured
            # when PROCESSING_API_URL is unset, and that must fall back to
            # the local delete like any other Processing failure - cleanup
            # must never fail the send result.
            client = None
            try:
                client = build_client(self._settings)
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
                if client is not None:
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

    async def ensure_default_topics(self):
        """Creates missing built-in topics; existing ones keep their state.

        Rollback/dev fallback only: the Beanie migration
        `20261213170000_seed_default_push_topics` is the primary seeding
        mechanism. The lifespan calls this solely while
        `PUSH_TOPICS_VIA_PROCESSING` is off, so deployments that never run
        migrations (local dev) still get topics, and the two paths cannot
        double-seed (both insert-missing-by-key).
        """
        existing = { t.key for t in await self._topics.get_all_topics() }
        for order, definition in enumerate(DEFAULT_TOPICS):
            if definition.key in existing:
                continue
            try:
                await self._topics.add_topic(PushTopic(
                    key         = definition.key,
                    name        = LocalizableValue(definition.name),
                    description = LocalizableValue(definition.description),
                    order       = order,
                ))
            except DuplicateKeyError:
                # A concurrent startup (another replica, or the migrate
                # service) inserted the same key first; the unique index
                # on `key` kept exactly one row, which is all we need.
                continue
            logger.info(f"Created push topic {definition.key}")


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
