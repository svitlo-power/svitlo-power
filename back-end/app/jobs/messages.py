from injector import Injector
from apscheduler.schedulers.asyncio import AsyncIOScheduler

from app.settings import Settings
from app.services import MessageProcessorService
from shared.features import feature_flags, FeatureFlag

def register(_: Settings, injector: Injector):

    async def periodic_send_message():
        # Inverted gate: the legacy in-process send runs while the migration
        # flag is **off**, and the back-end hands delivery to the Processor
        # once it is on. Until this shipped, the rollback for the capability
        # was a redeploy rather than a flag change (#227).
        if not feature_flags.is_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING):
            message_processor: MessageProcessorService = injector.get(MessageProcessorService)
            await message_processor.periodic_send()

    scheduler = injector.get(AsyncIOScheduler)
    scheduler.add_job(
        id      = 'periodic_send_message',
        func    = periodic_send_message,
        trigger = 'interval',
        seconds = 60,
    )
