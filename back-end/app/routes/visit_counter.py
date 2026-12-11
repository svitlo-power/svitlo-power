from fastapi import FastAPI, Query
from fastapi_injector import Injected
from app.routes.admin_reads import call_processing, via_processing
from app.services import VisitCounterService
from app.settings import Settings
from shared.features import FeatureFlag


def register(app: FastAPI):

    @app.post("/api/visit/add")
    async def visit(
        visit_type: str | None = Query(None, alias="type"),
        visit_date: str | None = Query(None, alias="date"),
        visit_counter = Injected(VisitCounterService),
    ):
        await visit_counter.add_visit(visit_type, visit_date)
        return { "success": True }

    @app.get("/api/visit/stats")
    async def stats(
        visit_counter = Injected(VisitCounterService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.VISIT_STATS_VIA_PROCESSING):
            return await call_processing(
                settings,
                "visits.stats",
                lambda client: client.get("/internal/v1/visits/stats"),
            )
        return await visit_counter.get_today_stats()
