from datetime import date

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
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.VISIT_STATS_VIA_PROCESSING):
            # The legacy service resolves the date (parse, else today) and
            # ignores unknown types; keep that here and let Processing own
            # the increment. The visits_updated broadcast stays local.
            if visit_type == "total":
                payload = {"type": "total"}
            elif visit_type == "daily":
                try:
                    resolved = date.fromisoformat(visit_date) if visit_date else date.today()
                except Exception:
                    resolved = date.today()
                payload = {"type": "daily", "date": resolved.isoformat()}
            else:
                payload = None

            if payload is not None:
                await call_processing(
                    settings,
                    "visits.add",
                    lambda client: client.post("/internal/v1/visits/add", payload),
                )
            # Deliberately NOT via after_mutation: legacy add_visit
            # broadcasts unconditionally (even for unknown types, where
            # payload is None), and visits_updated is not snapshot data -
            # subscribers refetch /api/visit/stats directly. The
            # producer-active gate in after_mutation exists for
            # snapshot-mirroring events; gating this one would suppress
            # broadcasts legacy always sent.
            await visit_counter.broadcast_public("visits_updated")
            return { "success": True }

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
