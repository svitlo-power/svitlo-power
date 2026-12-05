"""Tests for app/jobs/messages.py."""
import asyncio
from unittest.mock import AsyncMock, MagicMock

from app.jobs.messages import register
from app.services import MessageProcessorService


def _harness():
    """Registers the job and returns its call kwargs plus the service stub."""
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

    return scheduler.add_job.call_args[1], mock_service, scheduler


class TestRegister:
    def test_register_adds_periodic_send_message_job(self):
        call_kwargs, _, _ = _harness()

        assert call_kwargs["id"] == "periodic_send_message"
        assert call_kwargs["trigger"] == "interval"
        assert call_kwargs["seconds"] == 60

    def test_register_gets_scheduler_from_injector(self):
        _, _, scheduler = _harness()

        scheduler.add_job.assert_called_once()

    def test_the_job_is_registered_once(self):
        call_kwargs, _, scheduler = _harness()

        scheduler.add_job.assert_called_once()
        assert call_kwargs["func"] is not None


class TestTickAlwaysRuns:
    """The tick is not gated on the migration flag (#227).

    `periodic_send` is what renders *and* hands the message to the Processor, so
    gating the tick on `FEATURE_MESSAGE_DELIVERY_PROCESSING` would turn the
    back-end sender off altogether rather than switch owners: with the flag on,
    nothing would be delivered at all. Which owner sends is decided inside
    `periodic_send`.
    """

    def test_the_tick_runs(self):
        call_kwargs, mock_service, _ = _harness()

        asyncio.run(call_kwargs["func"]())

        mock_service.periodic_send.assert_awaited_once()

    def test_the_tick_runs_once_per_invocation(self):
        call_kwargs, mock_service, _ = _harness()
        job_func = call_kwargs["func"]

        asyncio.run(job_func())
        asyncio.run(job_func())

        assert mock_service.periodic_send.await_count == 2