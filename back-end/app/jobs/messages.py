from injector import Injector
from apscheduler.schedulers.asyncio import AsyncIOScheduler

from app.settings import Settings
from app.services import MessageProcessorService

def register(_: Settings, injector: Injector):

    async def periodic_send_message():
        # The tick always runs. What it does with a due message depends on the
        # migration flag, and that decision lives in `periodic_send`: with
        # `FEATURE_MESSAGE_DELIVERY_PROCESSING` on it renders and hands the
        # message to `POST /internal/v1/messages/deliver`, with it off it sends
        # in-process through `TelegramService` (#227).
        #
        # Gating the tick itself on the flag would turn the back-end sender off
        # altogether rather than switching owners, so nothing would be delivered
        # at all once the flag is on.
        message_processor: MessageProcessorService = injector.get(MessageProcessorService)
        await message_processor.periodic_send()

    scheduler = injector.get(AsyncIOScheduler)
    scheduler.add_job(
        id      = 'periodic_send_message',
        func    = periodic_send_message,
        trigger = 'interval',
        seconds = 60,
    )
