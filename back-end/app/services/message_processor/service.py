import logging
from datetime import datetime, timedelta, timezone
from beanie import PydanticObjectId
from injector import inject

from app.clients import ProcessingClient, build_client
from app.repositories import IBotsRepository, IChatsRepository, IMessagesRepository
from app.routes.admin_reads import after_mutation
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


    async def _deliver(
        self,
        client: ProcessingClient,
        message,
        scheduled_at,
        message_content,
    ) -> bool:
        """Hands one rendered message to the Processor.

        Returns whether the delivery was accepted. A failure is logged and the
        message is retried on the next tick: the endpoint dedups on
        `delivery_id`, so a retry cannot double-send (#227).

        The caller owns `client`, which is reused across the tick: a session per
        message would mean a new TCP+TLS connection for every message.
        """
        delivery_id = compute_delivery_id(
            _text(message.id),
            _text(message.channel_id),
            scheduled_at,
        )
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


    async def _stamp_last_sent(self, client, message):
        """Stamps `last_sent_time` after a successful Processing delivery.

        Behind `MESSAGES_VIA_PROCESSING` the stamp is a Processing write; a
        failure falls back to the local write so scheduling cannot spin on
        an unstamped message (delivery dedups, so no double-send either way).
        """
        if feature_flags.is_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING):
            try:
                await client.patch(
                    f"/internal/v1/messages/{_text(message.id)}/last-sent", {}
                )
                return
            except Exception as e:
                logger.error(
                    f"Processing last-sent stamp failed for '{message.name}': {e}; "
                    "falling back to the local write "
                    "(MESSAGES_VIA_PROCESSING=on, Processing unreachable)"
                )
        await self._messages.set_last_sent(message.id)


    def _scheduled_at(self, message, info) -> datetime:
        """The tick a `delivery_id` is computed from.

        `info.next_send_time` is `last_sent_time + timeout`, clamped to now, so
        it moves with every render of a message that has not been sent yet — a
        retry after a lost response would then look like a new tick and send
        twice.

        Anchoring on `last_sent_time + timeout` instead keeps the tick stable
        for every retry, which is what makes the Processor's dedup work. With no
        `last_sent_time` there is no earlier tick to anchor on, so `next_send_time`
        is the only value available.
        """
        if message.last_sent_time is None:
            return info.next_send_time
        anchored = message.last_sent_time.replace(tzinfo=timezone.utc) + timedelta(
            seconds=info.timeout
        )
        # A clamped `next_send_time` is "now", so an anchored tick in the future
        # would defer a message the generator already considers due.
        return min(anchored, info.next_send_time)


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

        # One client for the whole tick, so the messages share a session.
        client: ProcessingClient | None = None
        if use_processing and messages:
            try:
                client = build_client(self._settings)
            except Exception as e:
                # A misconfigured client means nothing can be delivered this
                # round. The in-process send stays available as the rollback
                # path, so the tick falls back to it rather than dropping every
                # message until the configuration is fixed.
                logger.error(
                    f"Cannot deliver messages, sending in-process: {e}"
                )
                use_processing = False

        try:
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

                    scheduled_at = self._scheduled_at(message, info)

                    # `last_sent_time` is stamped only after a 2xx, so a failure
                    # is retried on the next tick; one rejected message cannot
                    # block the rest of the tick.
                    if await self._deliver(
                        client, message, scheduled_at, info.message
                    ):
                        await self._stamp_last_sent(client, message)
                        message.last_sent_time = datetime.now(timezone.utc)
                except Exception as e:
                    logger.error(f"Error sending message '{message.name}': {e}")
        finally:
            if client is not None:
                await client.close()


    async def handle_incoming_message(self, bot_id: PydanticObjectId, message, app=None):
        if 'message' in message:
            chat_id = message["message"]["chat"]["id"]

            if feature_flags.is_enabled(FeatureFlag.CHATS_VIA_PROCESSING):
                # Processing decides the outcome and records the chat
                # request; the pong reply and the broadcast stay here. A
                # Processing failure is logged and swallowed: the webhook
                # must always answer ok.
                client = build_client(self._settings)
                try:
                    result = await client.post(
                        "/internal/v1/chats/incoming",
                        {"chatId": str(chat_id), "botId": str(bot_id)},
                    )
                except Exception as e:
                    logger.error(f"Error processing incoming chat message: {e}")
                    return
                finally:
                    await client.close()

                outcome = (result or {}).get("outcome")
                if outcome == "allowed":
                    # Non-text messages (photos, stickers) have no 'text'
                    # key: this raises KeyError, caught by the webhook
                    # route's handler and dropped - exactly as the legacy
                    # branch below behaves. Parity, not a proxy gap.
                    text = message['message']['text']
                    await self._telegram.send_message(bot_id, chat_id, f"pong '{text}'")
                elif outcome == "requested":
                    await after_mutation(app, private_event="chats_updated")
                    logger.warning(f'request from not allowed chat {chat_id}')
                return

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
