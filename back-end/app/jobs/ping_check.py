from injector import Injector
from apscheduler.schedulers.asyncio import AsyncIOScheduler

from app.services import IExtDeviceService
from app.settings import Settings
from shared.features import feature_flags, FeatureFlag


def register(settings: Settings, injector: Injector):
    scheduler = injector.get(AsyncIOScheduler)

    async def check_pings():
        # Only run the scheduled check if migration is NOT enabled (legacy path)
        if not feature_flags.is_enabled(FeatureFlag.PING_CHECK_PROCESSING):
            service = injector.get(IExtDeviceService)
            await service.check_pings()

    scheduler.add_job(
        id      = 'ping_check',
        func    = check_pings,
        trigger = 'interval',
        seconds = 30,
    )
