"""Tests for app/services/messages/service.py."""
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from beanie import PydanticObjectId

from app.services.messages.service import MessagesService
from app.services.telegram.service import TelegramService
from app.services.interfaces import IMessageGeneratorService, MessageItem
from app.models.api import (
    MessageListResponseModel,
    MessageEditResponseModel,
    MessageCreateRequest,
    MessageUpdateRequest,
    MessagePreviewRequest,
    MessagePreviewResponse,
)
from shared.features import FeatureFlag, feature_flags
from shared.models.message import Message
from shared.models.bot import Bot
from shared.models.station import Station


@pytest.fixture(autouse=True)
def mock_settings():
    """Settings stub.

    The service reads `PROCESSING_API_URL` / `INTERNAL_API_TOKEN` only when the
    message-preview proxy is enabled, which the feature-flag fixtures leave off.
    """
    settings = MagicMock()
    settings.PROCESSING_API_URL = "http://svitlo-power-processing:8100"
    settings.INTERNAL_API_TOKEN = "test-token"
    settings.INTERNAL_API_TIMEOUT_SECONDS = 10.0
    return settings


@pytest.fixture(autouse=True)
def reset_message_preview_flag():
    """Restores the flag after each case.

    `feature_flags` is a process-wide singleton, so a case that enables
    `MESSAGE_PREVIEW_PROCESSING` would otherwise change what the next one sees.
    """
    yield
    feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, False)


class TestMessagesServiceInit:
    def test_init_stores_dependencies(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        assert service._messages is mock_messages_repo
        assert service._stations is mock_stations_repo
        assert service._message_generator is mock_message_generator
        assert service._telegram is mock_telegram


class TestMessagesServiceGetMessages:
    @pytest.mark.asyncio
    async def test_get_messages_returns_list(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        bot = Bot(token="token", enabled=True, hook_enabled=True)
        message = Message(name="Test", channel_id="channel", bot=bot, enabled=True, language="en")
        mock_messages_repo.get_messages = AsyncMock(return_value=[message])
        mock_telegram.get_bot_info = AsyncMock(return_value=MagicMock(username="test_bot"))
        mock_telegram.get_chat_info = AsyncMock(return_value=MagicMock(title="Test Channel"))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service.get_messages(all=True)
        assert len(result) == 1
        assert isinstance(result[0], MessageListResponseModel)
        assert result[0].name == "Test"

    @pytest.mark.asyncio
    async def test_get_messages_reports_migrated_flag(self):
        """The list response carries the delivery gate so the UI can show it."""
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        bot = Bot(token="token", enabled=True, hook_enabled=True)
        migrated = Message(name="Migrated", channel_id="channel", bot=bot, enabled=True, migrated=True)
        legacy = Message(name="Legacy", channel_id="channel", bot=bot, enabled=True, migrated=False)
        mock_messages_repo.get_messages = AsyncMock(return_value=[migrated, legacy])
        mock_telegram.get_bot_info = AsyncMock(return_value=MagicMock(username="test_bot"))
        mock_telegram.get_chat_info = AsyncMock(return_value=MagicMock(title="Test Channel"))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service.get_messages(all=True)

        assert [item.migrated for item in result] == [True, False]

    @pytest.mark.asyncio
    async def test_get_messages_empty_list(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_messages_repo.get_messages = AsyncMock(return_value=[])

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service.get_messages(all=True)
        assert result == []


class TestMessagesServiceIsMigrated:
    """The preview proxy asks which engine a stored message is written in.

    A legacy message is still Jinja2, so the Processor would fail on it; only a
    migrated one is JavaScript.
    """

    def _service(self, repo):
        return MessagesService(
            MagicMock(),
            repo,
            MagicMock(),
            MagicMock(spec=IMessageGeneratorService),
            MagicMock(spec=TelegramService),
            mock_settings,
        )

    @pytest.mark.asyncio
    async def test_true_for_a_migrated_message(self):
        repo = MagicMock()
        repo.get_message = AsyncMock(
            return_value=Message(name="M", channel_id="c", bot=Bot(token="t"), migrated=True)
        )

        assert await self._service(repo).is_migrated(PydanticObjectId()) is True

    @pytest.mark.asyncio
    async def test_false_for_a_legacy_message(self):
        repo = MagicMock()
        repo.get_message = AsyncMock(
            return_value=Message(name="L", channel_id="c", bot=Bot(token="t"), migrated=False)
        )

        assert await self._service(repo).is_migrated(PydanticObjectId()) is False

    @pytest.mark.asyncio
    async def test_false_for_an_unknown_id(self):
        """The legacy generator is the safe default."""
        repo = MagicMock()
        repo.get_message = AsyncMock(return_value=None)

        assert await self._service(repo).is_migrated(PydanticObjectId()) is False

    @pytest.mark.asyncio
    async def test_false_without_an_id(self):
        """An unsaved draft has no stored content to consult."""
        repo = MagicMock()
        repo.get_message = AsyncMock(return_value=None)

        assert await self._service(repo).is_migrated(None) is False
        repo.get_message.assert_not_awaited()


class TestMessagesServiceGetMessage:
    @pytest.mark.asyncio
    async def test_get_message_returns_edit_response(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        bot = Bot(token="token", enabled=True, hook_enabled=True)
        message = Message(
            name="Test",
            channel_id="channel",
            bot=bot,
            enabled=True,
            language="en",
            message_template="Hello",
            should_send_template="True",
            timeout_template="300",
        )
        mock_messages_repo.get_message = AsyncMock(return_value=message)
        mock_telegram.get_bot_info = AsyncMock(return_value=MagicMock(username="test_bot"))
        mock_telegram.get_chat_info = AsyncMock(return_value=MagicMock(title="Test Channel"))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service.get_message(PydanticObjectId())
        assert isinstance(result, MessageEditResponseModel)
        assert result.name == "Test"

    @pytest.mark.asyncio
    async def test_get_message_reports_migrated_flag(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        bot = Bot(token="token", enabled=True, hook_enabled=True)
        message = Message(
            name="Test",
            channel_id="channel",
            bot=bot,
            enabled=True,
            language="en",
            message_template="Hello",
            should_send_template="True",
            timeout_template="300",
            migrated=True,
        )
        mock_messages_repo.get_message = AsyncMock(return_value=message)
        mock_telegram.get_bot_info = AsyncMock(return_value=MagicMock(username="test_bot"))
        mock_telegram.get_chat_info = AsyncMock(return_value=MagicMock(title="Test Channel"))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service.get_message(PydanticObjectId())

        assert result.migrated is True


class TestMessagesServiceCreateMessage:
    @pytest.mark.asyncio
    async def test_create_message_delegates_to_repository(self):
        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_messages_repo.create = AsyncMock(return_value=MagicMock(id=PydanticObjectId()))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        dto = MessageCreateRequest(
            name="Test",
            channelId="channel",
            stations=[],
            botId=PydanticObjectId(),
            messageTemplate="Hello",
            shouldSendTemplate="True",
            timeoutTemplate="300",
            enabled=True,
            language="en",
        )
        result = await service.create_message(dto)
        assert result is not None
        mock_messages_repo.create.assert_called_once()
        mock_events.broadcast_private.assert_called_once_with("messages_updated", None)

    @pytest.mark.asyncio
    async def test_create_marks_migrated_after_an_error_free_evaluation(self):
        """A message is only `migrated` once the Processor renders it cleanly."""
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_messages_repo = MagicMock()
        mock_messages_repo.create = AsyncMock(
            return_value=MagicMock(id=PydanticObjectId())
        )

        service = MessagesService(
            mock_events,
            mock_messages_repo,
            MagicMock(),
            MagicMock(spec=IMessageGeneratorService),
            MagicMock(spec=TelegramService),
            mock_settings,
        )

        client_stub = MagicMock()
        client_stub.post = AsyncMock(return_value={"success": True})
        client_stub.close = AsyncMock()

        dto = MessageCreateRequest(
            name="Test",
            channelId="channel",
            stations=[],
            botId=PydanticObjectId(),
            messageTemplate="Hello",
            shouldSendTemplate="True",
            timeoutTemplate="300",
            enabled=True,
            language="en",
        )

        with patch(
            "app.services.messages.service.build_client",
            return_value=client_stub,
        ):
            await service.create_message(dto)

        assert mock_messages_repo.create.await_args.args[0]["migrated"] is True

    @pytest.mark.asyncio
    async def test_create_leaves_migrated_false_when_evaluation_fails(self):
        """A broken template must never be silently marked migrated."""
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_messages_repo = MagicMock()
        mock_messages_repo.create = AsyncMock(
            return_value=MagicMock(id=PydanticObjectId())
        )

        service = MessagesService(
            mock_events,
            mock_messages_repo,
            MagicMock(),
            MagicMock(spec=IMessageGeneratorService),
            MagicMock(spec=TelegramService),
            mock_settings,
        )

        client_stub = MagicMock()
        client_stub.post = AsyncMock(
            side_effect=Exception("Error in 'Message' template: boom")
        )
        client_stub.close = AsyncMock()

        dto = MessageCreateRequest(
            name="Test",
            channelId="channel",
            stations=[],
            botId=PydanticObjectId(),
            messageTemplate="Hello",
            shouldSendTemplate="True",
            timeoutTemplate="300",
            enabled=True,
            language="en",
        )

        with patch(
            "app.services.messages.service.build_client",
            return_value=client_stub,
        ):
            await service.create_message(dto)

        assert mock_messages_repo.create.await_args.args[0]["migrated"] is False

    @pytest.mark.asyncio
    async def test_create_leaves_migrated_false_when_the_flag_is_off(self):
        """Flag off: the Python generator owns the message, so nothing to migrate."""
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, False)

        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_messages_repo = MagicMock()
        mock_messages_repo.create = AsyncMock(
            return_value=MagicMock(id=PydanticObjectId())
        )

        service = MessagesService(
            mock_events,
            mock_messages_repo,
            MagicMock(),
            MagicMock(spec=IMessageGeneratorService),
            MagicMock(spec=TelegramService),
            mock_settings,
        )

        dto = MessageCreateRequest(
            name="Test",
            channelId="channel",
            stations=[],
            botId=PydanticObjectId(),
            messageTemplate="Hello",
            shouldSendTemplate="True",
            timeoutTemplate="300",
            enabled=True,
            language="en",
        )

        with patch(
            "app.services.messages.service.build_client",
        ) as build:
            await service.create_message(dto)

        build.assert_not_called()
        assert mock_messages_repo.create.await_args.args[0]["migrated"] is False


class TestMessagesServiceUpdateMessage:
    @pytest.mark.asyncio
    async def test_update_message_delegates_to_repository(self):
        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_messages_repo.update = AsyncMock(return_value=MagicMock(id=PydanticObjectId()))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        dto = MessageUpdateRequest(
            name="Updated",
            channelId="channel",
            stations=[],
            botId=PydanticObjectId(),
            messageTemplate="Updated",
            shouldSendTemplate="True",
            timeoutTemplate="300",
            enabled=True,
            language="en",
        )
        result = await service.update_message(PydanticObjectId(), dto)
        assert result is not None
        mock_messages_repo.update.assert_called_once()
        mock_events.broadcast_private.assert_called_once_with("messages_updated", None)

    @pytest.mark.asyncio
    async def test_update_marks_migrated_after_an_error_free_evaluation(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_messages_repo = MagicMock()
        mock_messages_repo.update = AsyncMock(
            return_value=MagicMock(id=PydanticObjectId())
        )

        service = MessagesService(
            mock_events,
            mock_messages_repo,
            MagicMock(),
            MagicMock(spec=IMessageGeneratorService),
            MagicMock(spec=TelegramService),
            mock_settings,
        )

        client_stub = MagicMock()
        client_stub.post = AsyncMock(return_value={"success": True})
        client_stub.close = AsyncMock()

        dto = MessageUpdateRequest(
            name="Updated",
            channelId="channel",
            stations=[],
            botId=PydanticObjectId(),
            messageTemplate="Updated",
            shouldSendTemplate="True",
            timeoutTemplate="300",
            enabled=True,
            language="en",
        )

        with patch(
            "app.services.messages.service.build_client",
            return_value=client_stub,
        ):
            await service.update_message(PydanticObjectId(), dto)

        assert mock_messages_repo.update.await_args.args[1]["migrated"] is True

    @pytest.mark.asyncio
    async def test_update_leaves_migrated_false_on_a_timeout_error(self):
        """A runaway template is an evaluation error, so the flag stays false."""
        feature_flags.set_enabled(FeatureFlag.MESSAGE_PREVIEW_PROCESSING, True)

        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_messages_repo = MagicMock()
        mock_messages_repo.update = AsyncMock(
            return_value=MagicMock(id=PydanticObjectId())
        )

        service = MessagesService(
            mock_events,
            mock_messages_repo,
            MagicMock(),
            MagicMock(spec=IMessageGeneratorService),
            MagicMock(spec=TelegramService),
            mock_settings,
        )

        client_stub = MagicMock()
        client_stub.post = AsyncMock(
            side_effect=Exception(
                "Error in 'Message' template: InternalError: interrupted"
            )
        )
        client_stub.close = AsyncMock()

        dto = MessageUpdateRequest(
            name="Updated",
            channelId="channel",
            stations=[],
            botId=PydanticObjectId(),
            messageTemplate="while (true) {}",
            shouldSendTemplate="True",
            timeoutTemplate="300",
            enabled=True,
            language="en",
        )

        with patch(
            "app.services.messages.service.build_client",
            return_value=client_stub,
        ):
            await service.update_message(PydanticObjectId(), dto)

        assert mock_messages_repo.update.await_args.args[1]["migrated"] is False


class TestMessagesServiceSaveState:
    @pytest.mark.asyncio
    async def test_save_state_delegates_to_repository(self):
        mock_events = MagicMock()
        mock_events.broadcast_private = AsyncMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_messages_repo.save_state = AsyncMock()

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        await service.save_state(PydanticObjectId(), True)
        mock_messages_repo.save_state.assert_called_once()
        mock_events.broadcast_private.assert_called_once_with("messages_updated", None)


class TestMessagesServiceGetMessagePreview:
    @pytest.mark.asyncio
    async def test_get_message_preview_success(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_stations_repo.get_stations = AsyncMock(return_value=[])
        mock_messages_repo.get_message = AsyncMock(return_value=None)

        message_item = MessageItem(
            message="Hello World",
            timeout=300,
            should_send=True,
            next_send_time=datetime.now(timezone.utc),
            data=None,
        )
        mock_message_generator.generate_message = AsyncMock(return_value=message_item)

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        dto = MessagePreviewRequest(
            name="Test",
            messageTemplate="Hello",
            timeoutTemplate="300",
            shouldSendTemplate="True",
            stations=[],
            language="en",
        )
        result = await service.get_message_preview(dto)
        assert isinstance(result, MessagePreviewResponse)
        assert result.success is True
        assert result.message == "Hello World"

    @pytest.mark.asyncio
    async def test_preview_cannot_persist_anything(self):
        """A draft preview must not create, update or send a delivery.

        The legacy route was request-driven, so the only repository interaction
        is reading `last_sent_time` when an id is supplied.
        """
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_messages_repo.get_message = AsyncMock(return_value=None)
        mock_messages_repo.create = AsyncMock()
        mock_messages_repo.update = AsyncMock()
        mock_messages_repo.set_last_sent = AsyncMock()
        mock_stations_repo = MagicMock()
        mock_stations_repo.get_stations = AsyncMock(return_value=[])
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_message_generator.generate_message = AsyncMock(
            return_value=MessageItem(
                message="Hello",
                timeout=300,
                should_send=True,
                next_send_time=datetime.now(timezone.utc),
                data=None,
            )
        )

        service = MessagesService(
            mock_events,
            mock_messages_repo,
            mock_stations_repo,
            mock_message_generator,
            MagicMock(spec=TelegramService),
            mock_settings,
        )

        await service.get_message_preview(
            MessagePreviewRequest(
                name="Draft",
                messageTemplate="Hello",
                timeoutTemplate="300",
                stations=[],
                language="en",
            )
        )

        mock_messages_repo.create.assert_not_called()
        mock_messages_repo.update.assert_not_called()
        mock_messages_repo.set_last_sent.assert_not_called()

    @pytest.mark.asyncio
    async def test_get_message_preview_no_message_raises(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_stations_repo.get_stations = AsyncMock(return_value=[])
        mock_messages_repo.get_message = AsyncMock(return_value=None)
        mock_message_generator.generate_message = AsyncMock(return_value=None)

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        dto = MessagePreviewRequest(
            name="Test",
            messageTemplate="Hello",
            timeoutTemplate="300",
            stations=[],
            language="en",
        )
        with pytest.raises(Exception):
            await service.get_message_preview(dto)


class TestMessagesServiceGetBotName:
    @pytest.mark.asyncio
    async def test_get_bot_name_returns_username(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_telegram.get_bot_info = AsyncMock(return_value=MagicMock(username="test_bot"))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service._get_bot_name("bot_id_123")
        assert result == "test_bot"

    @pytest.mark.asyncio
    async def test_get_bot_name_returns_invalid_on_error(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_telegram.get_bot_info = AsyncMock(side_effect=Exception("API error"))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service._get_bot_name("bot_id_123")
        assert result == "Invalid bot identifier"


class TestMessagesServiceGetChannelName:
    @pytest.mark.asyncio
    async def test_get_channel_name_returns_title(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_telegram.get_chat_info = AsyncMock(return_value=MagicMock(title="Test Channel"))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service._get_channel_name("channel_id_123", "bot_id_456")
        assert result == "Test Channel"

    @pytest.mark.asyncio
    async def test_get_channel_name_returns_invalid_on_error(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        mock_telegram.get_chat_info = AsyncMock(side_effect=Exception("API error"))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        result = await service._get_channel_name("channel_id_123", "bot_id_456")
        assert result == "Invalid channel identifier"


class TestMessagesServiceGetMessagePreviewWithExistingMessage:
    @pytest.mark.asyncio
    async def test_get_message_preview_with_existing_message(self):
        mock_events = MagicMock()
        mock_messages_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_message_generator = MagicMock(spec=IMessageGeneratorService)
        mock_telegram = MagicMock(spec=TelegramService)

        bot = Bot(token="token", enabled=True, hook_enabled=True)
        existing_message = Message(
            name="Test",
            channel_id="channel",
            bot=bot,
            enabled=True,
            language="en",
            message_template="Hello",
            should_send_template="True",
            timeout_template="300",
            last_sent_time=datetime.now(timezone.utc),
        )
        mock_stations_repo.get_stations = AsyncMock(return_value=[])
        mock_messages_repo.get_message = AsyncMock(return_value=existing_message)
        mock_message_generator.generate_message = AsyncMock(return_value=MessageItem(
            message="Hello World",
            timeout=300,
            should_send=True,
            next_send_time=datetime.now(timezone.utc),
            data=None,
        ))

        service = MessagesService(mock_events, mock_messages_repo, mock_stations_repo, mock_message_generator, mock_telegram, mock_settings)
        dto = MessagePreviewRequest(
            name="Test",
            messageTemplate="Hello",
            timeoutTemplate="300",
            shouldSendTemplate="True",
            stations=[],
            language="en",
            id=PydanticObjectId(),
        )
        result = await service.get_message_preview(dto)
        assert isinstance(result, MessagePreviewResponse)
        assert result.success is True
