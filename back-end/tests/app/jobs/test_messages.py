"""Tests for app/jobs/messages.py."""
import asyncio
from unittest.mock import AsyncMock, MagicMock

from app.jobs.messages import register
from app.services import MessageProcessorService
from shared.features import feature_flags, FeatureFlag


def _harness():
    settings = MagicMock()
    injector = MagicMock()
    scheduler = MagicMock()
    injector.get.return_value = scheduler

    mock_service = MagicMock()
    mock_service.periodic_send = AsyncMock()

    def get_side_effect(cls):
        if cls is MessageProcessorService:
            return mock_service
        return scheduler

    injector.get.side_effect = get_side_effect

    register(settings, injector)

    call_kwargs = scheduler.add_job.call_args[1]
    return call_kwargs, mock_service


class TestRegister:
    def test_register_adds_periodic_send_message_job(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING, False)
        scheduler = MagicMock()
        injector = MagicMock()
        injector.get.return_value = scheduler

        register(MagicMock(), injector)

        scheduler.add_job.assert_called_once()
        call_kwargs = scheduler.add_job.call_args[1]
        assert call_kwargs["id"] == "periodic_send_message"
        assert call_kwargs["trigger"] == "interval"
        assert call_kwargs["seconds"] == 60

    def test_register_gets_scheduler_from_injector(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING, False)
        injector = MagicMock()
        injector.get.return_value = MagicMock()

        register(MagicMock(), injector)

        injector.get.assert_called()


class TestLegacyGate:
    """Exactly one sender is active for any flag value (#227).

    The gate is inverted: the legacy in-process `periodic_send` runs while
    `FEATURE_MESSAGE_DELIVERY_PROCESSING` is **off**, and the back-end hands
    delivery to the Processor once it is on.
    """

    def test_flag_off_runs_the_legacy_send(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING, False)
        call_kwargs, mock_service = _harness()

        asyncio.run(call_kwargs["func"]())

        mock_service.periodic_send.assert_awaited_once()

    def test_flag_on_does_not_run_the_legacy_send(self):
        feature_flags.set_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING, True)
        call_kwargs, mock_service = _harness()

        asyncio.run(call_kwargs["func"]())

        mock_service.periodic_send.assert_not_awaited()