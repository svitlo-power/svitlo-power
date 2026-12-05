import logging
from datetime import datetime, timezone
from beanie import PydanticObjectId
from injector import inject

from app.clients import ProcessingClient, build_client
from app.repositories import IBotsRepository, IChatsRepository, IMessagesRepository
from app.settings import Settings
from app.utils import compute_delivery_id
from ..interfaces import IMessageGeneratorService
from ..telegram import TelegramService
from shared.features import feature_flags, FeatureFlag
from shared.services.events.service import EventsService
from ..base import BaseService


logger = logging.getLogger(__name__)


def _text(value) -> str:
    """Renders an id for the wire.

    `Message.id` is a `PydanticObjectId` and `bot.id` a `Link`; both stringify
    to the id, but `str()` on a missing value would send `"None"`, so an absent
    id becomes an empty string the Processor rejects.
    """
    return "" if value is None else str(value)


@inject
class MessageProcessorService(BaseService):
    def __init__(
        self,
        events: EventsService,
        message_generator: IMessageGeneratorService,
        telegram: TelegramService,
        bots: IBotsRepository,
        chats: IChatsRepository,
        messages: IMessagesRepository,
        settings: Settings,
    ):
        super().__init__(events)
        self._message_generator = message_generator
        self._telegram = telegram
        self._bots = bots
        self._chats = chats
        self._messages = messages
        self._settings = settings


    async def _send_message(self, message, message_content):
        """Legacy in-process send.

        Kept for the rollback path only: `periodic_send` hands delivery to the
        Processor whenever `FEATURE_MESSAGE_DELIVERY_PROCESSING` is on, and the
        webhook reply below is request-driven rather than a scheduled capability.
        """
        try:
            await self._telegram.send_message(message.bot.id, message.channel_id, message_content)
            await self._messages.set_last_sent(message.id)
            message.last_sent_time = datetime.now(timezone.utc)
        except Exception as e:
            logger.error(f"Error sending message: {e}")


    async def _deliver(self, message, scheduled_at, message_content) -> bool:
        """Hands one rendered message to the Processor.

        Returns whether the delivery was accepted. A failure is logged and the
        message is retried on the next tick: the endpoint dedups on
        `delivery_id`, so a retry cannot double-send (#227).
        """
        delivery_id = compute_delivery_id(
            _text(message.id),
            _text(message.channel_id),
            scheduled_at,
        )
        client: ProcessingClient = build_client(self._settings)
        try:
            await client.post(
                "/internal/v1/messages/deliver",
                {
                    "deliveryId": delivery_id,
                    "messageId": _text(message.id),
                    "botId": _text(message.bot.id),
                    "channelId": _text(message.channel_id),
                    "content": message_content,
                    "scheduledAt": scheduled_at.isoformat(),
                },
            )
            return True
        except Exception as e:
            logger.error(
                f"Error delivering message '{message.name}' "
                f"(delivery_id={delivery_id}): {e}"
            )
            return False
        finally:
            await client.close()


    async def periodic_send(self):
        # Only the messages the Processor does not own. Without this the two
        # senders would be live over different message sets after cutover and
        # could send the same message twice (#227).
        messages = await self._messages.get_messages(migrated=False)

        # The flag picks the delivery owner, not whether the tick runs: with it
        # on the back-end renders and hands the message to the Processor, with
        # it off it sends in-process. Exactly one owner is live for any value.
        use_processing = feature_flags.is_enabled(
            FeatureFlag.MESSAGE_DELIVERY_PROCESSING
        )

        for message in messages:
            try:
                info = await self._message_generator.generate_message(message)
                if info is None or not info.should_send:
                    continue

                now = datetime.now(timezone.utc)
                if info.next_send_time > now:
                    continue

                if not use_processing:
                    await self._send_message(message, info.message)
                    continue

                # The tick the delivery id is computed from.
                # `next_send_time` is `last_sent_time + timeout`, clamped to now,
                # so it is stable for every retry of the same tick — which is
                # what makes the Processor's dedup work.
                scheduled_at = info.next_send_time

                # A separate call per message, so one rejected message cannot
                # block the rest of the tick. `last_sent_time` is stamped only
                # after a 2xx, so a failure is retried on the next tick.
                if await self._deliver(message, scheduled_at, info.message):
                    await self._messages.set_last_sent(message.id)
                    message.last_sent_time = datetime.now(timezone.utc)
            except Exception as e:
                logger.error(f"Error sending message '{message.name}': {e}")


    async def handle_incoming_message(self, bot_id: PydanticObjectId, message):
        if 'message' in message:
            chat_id = message["message"]["chat"]["id"]
            if not (await self._bots.get_is_hook_enabled(bot_id)):
                logger.info(f'hook processing is disabled for bot {bot_id}')
                return
            if (await self._chats.get_is_chat_allowed(chat_id, bot_id)):
                text = message['message']['text']
                await self._telegram.send_message(bot_id, chat_id, f"pong '{text}'")
            else:
                await self._chats.add_chat_request(chat_id, bot_id)
                self.broadcast_private("chats_updated")
                logger.warning(f'request from not allowed chat {chat_id}')
