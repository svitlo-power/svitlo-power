"""Tests for app/services/message_processor/service.py."""
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from beanie import PydanticObjectId

from app.services.message_processor.service import MessageProcessorService
from app.services.interfaces import IMessageGeneratorService, MessageItem
from app.services.telegram.service import TelegramService
from app.repositories import IBotsRepository, IChatsRepository, IMessagesRepository
from app.utils.delivery_id import compute_delivery_id
from shared.features import feature_flags, FeatureFlag
from shared.models.message import Message
from shared.models.bot import Bot


def _settings():
    settings = MagicMock()
    settings.PROCESSING_API_URL = "http://processing:8100"
    settings.INTERNAL_API_TOKEN = "token"
    settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0
    return settings


def _service(
    messages_repo=None,
    generator=None,
    telegram=None,
    settings=None,
):
    events = MagicMock()
    message_generator = generator or MagicMock(spec=IMessageGeneratorService)
    telegram_service = telegram or MagicMock(spec=TelegramService)
    bots_repo = MagicMock(spec=IBotsRepository)
    chats_repo = MagicMock(spec=IChatsRepository)
    messages = messages_repo or MagicMock(spec=IMessagesRepository)

    return MessageProcessorService(
        events,
        message_generator,
        telegram_service,
        bots_repo,
        chats_repo,
        messages,
        settings or _settings(),
    )


def _due_message(name="Test"):
    bot = Bot(token="token", enabled=True, hook_enabled=True)
    message = Message(
        name=name,
        channel_id="channel",
        bot=bot,
        enabled=True,
        language="en",
    )
    # A saved message always has ids; an unsaved one would stringify as "None"
    # and produce a delivery record every tick would share.
    message.id = PydanticObjectId()
    bot.id = PydanticObjectId()
    return message


def _due_item(next_send_time=None):
    return MessageItem(
        message="Hello",
        timeout=300,
        should_send=True,
        next_send_time=next_send_time
        or datetime.now(timezone.utc) - timedelta(seconds=1),
        data=None,
    )


@pytest.fixture(autouse=True)
def processing_flag_on():
    """Defaults every case to the Processor path.

    `feature_flags` is a process-wide singleton, so the previous value is
    restored rather than forced: forcing it on would leak the enabled state into
    every other test module in the process, which already sets it globally.
    """
    previous = feature_flags.is_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING)
    feature_flags.set_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING, True)
    yield
    feature_flags.set_enabled(
        FeatureFlag.MESSAGE_DELIVERY_PROCESSING, previous
    )


class TestMessageProcessorServiceInit:
    def test_init_stores_dependencies(self):
        mock_events = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)
        mock_bots_repo = MagicMock(spec=IBotsRepository)
        mock_chats_repo = MagicMock(spec=IChatsRepository)
        mock_messages_repo = MagicMock(spec=IMessagesRepository)
        settings = _settings()

        service = MessageProcessorService(
            mock_events,
            mock_message_generator,
            mock_telegram,
            mock_bots_repo,
            mock_chats_repo,
            mock_messages_repo,
            settings,
        )
        assert service._message_generator is mock_message_generator
        assert service._telegram is mock_telegram
        assert service._bots is mock_bots_repo
        assert service._chats is mock_chats_repo
        assert service._messages is mock_messages_repo
        assert service._settings is settings


class TestMessageProcessorServicePeriodicSend:
    @pytest.mark.asyncio
    async def test_periodic_send_no_messages(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.get_messages = AsyncMock(return_value=[])
        generator = MagicMock(spec=IMessageGeneratorService)

        service = _service(messages_repo=messages_repo, generator=generator)
        await service.periodic_send()

        generator.generate_message.assert_not_called()

    @pytest.mark.asyncio
    async def test_periodic_send_only_loads_legacy_messages(self):
        """The legacy sender must not touch messages the Processor owns.

        Without the `migrated=False` filter both senders would be live over
        different message sets after cutover and could double-send (#227).
        """
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.get_messages = AsyncMock(return_value=[])

        service = _service(messages_repo=messages_repo)
        await service.periodic_send()

        messages_repo.get_messages.assert_awaited_once_with(migrated=False)

    @pytest.mark.asyncio
    async def test_periodic_send_hands_delivery_to_the_processor(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        message = _due_message()
        messages_repo.get_messages = AsyncMock(return_value=[message])
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        item = _due_item()
        generator.generate_message = AsyncMock(return_value=item)

        telegram = MagicMock(spec=TelegramService)
        telegram.send_message = AsyncMock()

        client = MagicMock()
        client.post = AsyncMock(return_value={"success": True})
        client.close = AsyncMock()

        service = _service(
            messages_repo=messages_repo, generator=generator, telegram=telegram
        )
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        # The back-end renders and sends only through the endpoint: no
        # TelegramService call on the delivery path (#227).
        telegram.send_message.assert_not_called()
        path, payload = client.post.await_args.args
        assert path == "/internal/v1/messages/deliver"
        assert payload["messageId"] == str(message.id)
        assert payload["botId"] == str(message.bot.id)
        assert payload["channelId"] == "channel"
        assert payload["content"] == "Hello"
        assert payload["scheduledAt"] == item.next_send_time.isoformat()
        assert payload["deliveryId"] == compute_delivery_id(
            str(message.id), "channel", item.next_send_time
        )
        messages_repo.set_last_sent.assert_awaited_once_with(message.id)

    @pytest.mark.asyncio
    async def test_periodic_send_stamps_via_processing_when_flag_on(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        message = _due_message()
        messages_repo.get_messages = AsyncMock(return_value=[message])
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=_due_item())

        client = MagicMock()
        client.post = AsyncMock(return_value={"success": True})
        client.patch = AsyncMock(return_value={"success": True})
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, True)
        try:
            with patch(
                "app.services.message_processor.service.build_client",
                return_value=client,
            ):
                await service.periodic_send()
        finally:
            feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, False)

        path, _payload = client.patch.await_args.args
        assert path == f"/internal/v1/messages/{message.id}/last-sent"
        messages_repo.set_last_sent.assert_not_called()

    @pytest.mark.asyncio
    async def test_periodic_send_stamp_failure_falls_back_to_local_write(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        message = _due_message()
        messages_repo.get_messages = AsyncMock(return_value=[message])
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=_due_item())

        client = MagicMock()
        client.post = AsyncMock(return_value={"success": True})
        client.patch = AsyncMock(side_effect=Exception("processor down"))
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, True)
        try:
            with patch(
                "app.services.message_processor.service.build_client",
                return_value=client,
            ):
                await service.periodic_send()
        finally:
            feature_flags.set_enabled(FeatureFlag.MESSAGES_VIA_PROCESSING, False)

        messages_repo.set_last_sent.assert_awaited_once_with(message.id)

    @pytest.mark.asyncio
    async def test_periodic_send_stamps_last_sent_only_after_a_2xx(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        message = _due_message()
        messages_repo.get_messages = AsyncMock(return_value=[message])
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=_due_item())

        client = MagicMock()
        client.post = AsyncMock(side_effect=Exception("processor down"))
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        messages_repo.set_last_sent.assert_not_called()

    @pytest.mark.asyncio
    async def test_one_rejected_message_does_not_block_the_tick(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        first = _due_message("first")
        second = _due_message("second")
        messages_repo.get_messages = AsyncMock(return_value=[first, second])
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=_due_item())

        client = MagicMock()
        client.post = AsyncMock(
            side_effect=[Exception("rejected"), {"success": True}]
        )
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        assert client.post.await_count == 2
        messages_repo.set_last_sent.assert_awaited_once_with(second.id)

    @pytest.mark.asyncio
    async def test_periodic_send_with_message_should_not_send(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        message = _due_message()
        messages_repo.get_messages = AsyncMock(return_value=[message])

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(
            return_value=MessageItem(
                message="Hello",
                timeout=300,
                should_send=False,
                next_send_time=datetime.now(timezone.utc),
                data=None,
            )
        )

        client = MagicMock()
        client.post = AsyncMock()
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        client.post.assert_not_called()

    @pytest.mark.asyncio
    async def test_periodic_send_with_a_future_next_send_time_waits(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.get_messages = AsyncMock(return_value=[_due_message()])

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(
            return_value=_due_item(
                next_send_time=datetime.now(timezone.utc) + timedelta(seconds=60)
            )
        )

        client = MagicMock()
        client.post = AsyncMock()
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        client.post.assert_not_called()

    @pytest.mark.asyncio
    async def test_periodic_send_with_none_message_item(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.get_messages = AsyncMock(return_value=[_due_message()])

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=None)

        client = MagicMock()
        client.post = AsyncMock()
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        client.post.assert_not_called()

    @pytest.mark.asyncio
    async def test_periodic_send_exception_handled(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.get_messages = AsyncMock(return_value=[_due_message()])

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(
            side_effect=Exception("Generator error")
        )

        client = MagicMock()
        client.post = AsyncMock()
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        generator.generate_message.assert_called_once()
        client.post.assert_not_called()

    @pytest.mark.asyncio
    async def test_the_client_is_always_closed(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.get_messages = AsyncMock(return_value=[_due_message()])
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=_due_item())

        client = MagicMock()
        client.post = AsyncMock(side_effect=Exception("boom"))
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        client.close.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_one_client_is_shared_by_the_whole_tick(self):
        """A session per message would mean a new TCP+TLS connection each time."""
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.get_messages = AsyncMock(
            return_value=[_due_message("first"), _due_message("second")]
        )
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=_due_item())

        client = MagicMock()
        client.post = AsyncMock(return_value={"success": True})
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ) as build:
            await service.periodic_send()

        build.assert_called_once()
        assert client.post.await_count == 2
        client.close.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_a_retry_of_an_unsent_tick_keeps_the_same_delivery_id(self):
        """`next_send_time` is clamped to now, so it moves on every render.

        Anchoring on `last_sent_time + timeout` keeps the tick stable, so a
        retry after a lost response dedups instead of sending twice (#227).
        """
        messages_repo = MagicMock(spec=IMessagesRepository)
        message = _due_message()
        last_sent = datetime.now(timezone.utc) - timedelta(seconds=600)
        message.last_sent_time = last_sent
        messages_repo.get_messages = AsyncMock(return_value=[message])
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        # The generator clamps a past tick to "now".
        generator.generate_message = AsyncMock(
            return_value=_due_item(
                next_send_time=datetime.now(timezone.utc) - timedelta(seconds=1)
            )
        )

        client = MagicMock()
        client.post = AsyncMock(return_value={"success": True})
        client.close = AsyncMock()

        service = _service(messages_repo=messages_repo, generator=generator)
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        expected = last_sent + timedelta(seconds=300)
        _, payload = client.post.await_args.args
        assert payload["scheduledAt"] == expected.isoformat()
        assert payload["deliveryId"] == compute_delivery_id(
            str(message.id), "channel", expected
        )

    @pytest.mark.asyncio
    async def test_a_misconfigured_client_falls_back_to_the_legacy_send(self):
        """A broken client must not silently drop every message for a tick."""
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.get_messages = AsyncMock(
            return_value=[_due_message("first"), _due_message("second")]
        )
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=_due_item())

        telegram = MagicMock(spec=TelegramService)
        telegram.send_message = AsyncMock()

        service = _service(
            messages_repo=messages_repo,
            generator=generator,
            telegram=telegram,
        )
        with patch(
            "app.services.message_processor.service.build_client",
            side_effect=Exception("PROCESSING_API_URL is not configured"),
        ) as build:
            await service.periodic_send()

        # Once for the tick, then the rollback path delivered both messages.
        build.assert_called_once()
        assert telegram.send_message.await_count == 2


class TestMessageProcessorServiceLegacySend:
    """The in-process send stays for the rollback path only."""

    @pytest.mark.asyncio
    async def test_flag_off_sends_in_process(self):
        """The rollback path: same tick, no Processor call (#227).

        Gating the *tick* on the flag instead of the delivery owner would turn
        the back-end sender off altogether, so nothing would be delivered at all
        once the flag is on.
        """
        feature_flags.set_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING, False)

        messages_repo = MagicMock(spec=IMessagesRepository)
        message = _due_message()
        messages_repo.get_messages = AsyncMock(return_value=[message])
        messages_repo.set_last_sent = AsyncMock()

        generator = MagicMock(spec=IMessageGeneratorService)
        generator.generate_message = AsyncMock(return_value=_due_item())

        telegram = MagicMock(spec=TelegramService)
        telegram.send_message = AsyncMock()

        client = MagicMock()
        client.post = AsyncMock()
        client.close = AsyncMock()

        service = _service(
            messages_repo=messages_repo, generator=generator, telegram=telegram
        )
        with patch(
            "app.services.message_processor.service.build_client",
            return_value=client,
        ):
            await service.periodic_send()

        telegram.send_message.assert_awaited_once()
        client.post.assert_not_called()
        messages_repo.set_last_sent.assert_awaited_once_with(message.id)

    @pytest.mark.asyncio
    async def test_send_message_stamps_last_sent(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.set_last_sent = AsyncMock()

        telegram = MagicMock(spec=TelegramService)
        telegram.send_message = AsyncMock()

        service = _service(messages_repo=messages_repo, telegram=telegram)
        message = _due_message()

        await service._send_message(message, "Hello")

        telegram.send_message.assert_awaited_once()
        messages_repo.set_last_sent.assert_awaited_once_with(message.id)

    @pytest.mark.asyncio
    async def test_send_message_exception_handled(self):
        messages_repo = MagicMock(spec=IMessagesRepository)
        messages_repo.set_last_sent = AsyncMock()

        telegram = MagicMock(spec=TelegramService)
        telegram.send_message = AsyncMock(side_effect=Exception("Telegram error"))

        service = _service(messages_repo=messages_repo, telegram=telegram)

        await service._send_message(_due_message(), "Hello")

        messages_repo.set_last_sent.assert_not_called()


class TestMessageProcessorServiceHandleIncomingMessage:
    @pytest.mark.asyncio
    async def test_handle_incoming_message_hook_disabled(self):
        service = _service()
        service._bots.get_is_hook_enabled = AsyncMock(return_value=False)

        await service.handle_incoming_message(
            PydanticObjectId(),
            {"message": {"chat": {"id": "123"}, "text": "hello"}},
        )

        service._telegram.send_message.assert_not_called()

    @pytest.mark.asyncio
    async def test_handle_incoming_message_chat_not_allowed(self):
        service = _service()
        service._bots.get_is_hook_enabled = AsyncMock(return_value=True)
        service._chats.get_is_chat_allowed = AsyncMock(return_value=False)
        service._chats.add_chat_request = AsyncMock()

        await service.handle_incoming_message(
            PydanticObjectId(),
            {"message": {"chat": {"id": "123"}, "text": "hello"}},
        )

        service._chats.add_chat_request.assert_called_once()
        service._telegram.send_message.assert_not_called()

    @pytest.mark.asyncio
    async def test_handle_incoming_message_chat_allowed(self):
        service = _service()
        service._bots.get_is_hook_enabled = AsyncMock(return_value=True)
        service._chats.get_is_chat_allowed = AsyncMock(return_value=True)
        service._telegram.send_message = AsyncMock()

        await service.handle_incoming_message(
            PydanticObjectId(),
            {"message": {"chat": {"id": "123"}, "text": "hello"}},
        )

        service._telegram.send_message.assert_called_once()

    @pytest.mark.asyncio
    async def test_handle_incoming_message_no_message_key(self):
        service = _service()

        await service.handle_incoming_message(
            PydanticObjectId(), {"other": "data"}
        )

        service._telegram.send_message.assert_not_called()

    @pytest.mark.asyncio
    async def test_handle_incoming_message_via_processing_allowed_pongs(self):
        service = _service()
        service._telegram.send_message = AsyncMock()
        client = MagicMock()
        client.post = AsyncMock(return_value={"outcome": "allowed"})
        client.close = AsyncMock()
        feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, True)
        try:
            with patch(
                "app.services.message_processor.service.build_client",
                return_value=client,
            ):
                await service.handle_incoming_message(
                    PydanticObjectId(),
                    {"message": {"chat": {"id": "123"}, "text": "hello"}},
                    app=MagicMock(),
                )
        finally:
            feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, False)

        path, payload = client.post.await_args.args
        assert path == "/internal/v1/chats/incoming"
        assert payload["chatId"] == "123"
        service._telegram.send_message.assert_called_once()
        service._chats.add_chat_request.assert_not_called()

    @pytest.mark.asyncio
    async def test_handle_incoming_message_via_processing_requested_broadcasts(self):
        service = _service()
        service._telegram.send_message = AsyncMock()
        client = MagicMock()
        client.post = AsyncMock(return_value={"outcome": "requested"})
        client.close = AsyncMock()
        feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, True)
        try:
            with patch(
                "app.services.message_processor.service.build_client",
                return_value=client,
            ), patch(
                "app.services.message_processor.service.after_mutation",
                new=AsyncMock(),
            ) as after:
                await service.handle_incoming_message(
                    PydanticObjectId(),
                    {"message": {"chat": {"id": "123"}, "text": "hello"}},
                    app=MagicMock(),
                )
        finally:
            feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, False)

        after.assert_awaited_once()
        service._telegram.send_message.assert_not_called()
        service._chats.add_chat_request.assert_not_called()

    @pytest.mark.asyncio
    async def test_handle_incoming_message_via_processing_failure_is_swallowed(self):
        service = _service()
        service._telegram.send_message = AsyncMock()
        client = MagicMock()
        client.post = AsyncMock(side_effect=Exception("processing down"))
        client.close = AsyncMock()
        feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, True)
        try:
            with patch(
                "app.services.message_processor.service.build_client",
                return_value=client,
            ):
                await service.handle_incoming_message(
                    PydanticObjectId(),
                    {"message": {"chat": {"id": "123"}, "text": "hello"}},
                    app=MagicMock(),
                )
        finally:
            feature_flags.set_enabled(FeatureFlag.CHATS_VIA_PROCESSING, False)

        service._telegram.send_message.assert_not_called()