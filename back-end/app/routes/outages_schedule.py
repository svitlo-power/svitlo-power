import asyncio
import logging

import aiohttp
from fastapi import FastAPI, HTTPException, Path, Depends
from fastapi_injector import Injected
from shared.services import OutagesScheduleService
from app.settings import Settings
from app.routes.admin_reads import call_processing, via_processing
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag

logger = logging.getLogger(__name__)


def register(app: FastAPI):
    @app.get("/api/outagesSchedule/regions")
    async def get_outage_regions(
        _ = Depends(jwt_required),
        outages_schedule = Injected(OutagesScheduleService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.OUTAGE_SCHEDULES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "outageSchedules.regions",
                lambda client: client.get("/internal/v1/outage-schedules/regions"),
            )
        try:
            return await outages_schedule.fetch_regions()
        except aiohttp.ClientResponseError as error:
            logger.warning("YASNO regions request failed: %s", error)
            raise HTTPException(
                status_code=404 if error.status == 404 else 502,
                detail="Unable to fetch YASNO regions",
            ) from error
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as error:
            logger.warning("YASNO regions request failed: %s", error)
            raise HTTPException(status_code=502, detail="Unable to fetch YASNO regions") from error

    @app.get("/api/outagesSchedule/providers/{region_name:path}")
    async def get_outage_providers(
        _ = Depends(jwt_required),
        region_name: str = Path(..., description="YASNO region name"),
        outages_schedule = Injected(OutagesScheduleService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.OUTAGE_SCHEDULES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "outageSchedules.providers",
                lambda client: client.get(
                    f"/internal/v1/outage-schedules/providers/{region_name}"
                ),
            )
        try:
            return await outages_schedule.fetch_providers_for_region(region_name)
        except KeyError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except aiohttp.ClientResponseError as error:
            logger.warning("YASNO providers request failed: %s", error)
            raise HTTPException(
                status_code=404 if error.status == 404 else 502,
                detail="Unable to fetch YASNO providers",
            ) from error
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as error:
            logger.warning("YASNO providers request failed: %s", error)
            raise HTTPException(status_code=502, detail="Unable to fetch YASNO providers") from error

    @app.get("/api/outagesSchedule/queues/{region_id}/{dso_id}")
    async def get_outage_queues(
        region_id: int,
        dso_id: int,
        _ = Depends(jwt_required),
        outages_schedule = Injected(OutagesScheduleService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.OUTAGE_SCHEDULES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "outageSchedules.queues",
                lambda client: client.get(
                    f"/internal/v1/outage-schedules/queues/{region_id}/{dso_id}"
                ),
            )
        try:
            return await outages_schedule.fetch_queues(region_id, dso_id)
        except aiohttp.ClientResponseError as error:
            logger.warning("YASNO queues request failed: %s", error)
            raise HTTPException(
                status_code=404 if error.status == 404 else 502,
                detail="Unable to fetch YASNO queues",
            ) from error
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as error:
            logger.warning("YASNO queues request failed: %s", error)
            raise HTTPException(status_code=502, detail="Unable to fetch YASNO queues") from error

    @app.get("/api/outagesSchedule/outagesSchedule/{queue}")
    async def get_outages_schedule(
        queue: str = Path(..., description="Queue name"),
        outages_schedule = Injected(OutagesScheduleService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.OUTAGE_SCHEDULES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "outageSchedules.schedule",
                lambda client: client.get(
                    f"/internal/v1/outage-schedules/schedule/{queue}"
                ),
            )
        sched = await outages_schedule.get_schedule_async(queue)
        if sched is None or queue not in sched.root:
            raise HTTPException(status_code=404, detail=f"No schedule found for queue {queue}")
        # Return unwrapped UnitSchedule data (days array) as expected by front-end
        return sched.root[queue].model_dump()
