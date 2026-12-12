from fastapi import FastAPI, Depends
from fastapi_injector import Injected
from app.routes.admin_reads import call_processing, via_processing
from app.services import LookupsService
from app.settings import Settings
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag


def register(app: FastAPI):

    @app.get("/api/lookup/{lookup_name}")
    async def get_lookup_values(
        lookup_name: str,
        _ = Depends(jwt_required),
        lookups = Injected(LookupsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.LOOKUPS_VIA_PROCESSING):
            # The legacy route 500s on unknown names (KeyError) and on the
            # building/message lookups (broken model calls); the Processing
            # answers the correct pairs, and [] for unknown names.
            return await call_processing(
                settings,
                "lookups.get",
                lambda client: client.get(f"/internal/v1/lookups/{lookup_name}"),
            )
        return await lookups.get_lookup_values(lookup_name)
