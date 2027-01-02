import logging
from beanie import PydanticObjectId
from fastapi import Body, FastAPI, Depends, HTTPException, Path, Request, status
from fastapi_injector import Injected
from app.models.api import GridPowerRequest, ExtDataCreateRequest, ExtDataListRequest
from app.services import ExtDataService
from app.settings import Settings
from app.routes.admin_reads import (
    after_mutation,
    call_mutation,
    call_processing,
    via_processing,
)
from app.utils.jwt_dependencies import get_jwt_username, jwt_reporter_only, jwt_required
from shared.features import FeatureFlag


logger = logging.getLogger(__name__)


def register(app: FastAPI):

    @app.post("/api/ext-data/list")
    async def get_ext_data_list(
        body: ExtDataListRequest,
        _ = Depends(jwt_required),
        ext_data_service = Injected(ExtDataService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.EXT_DATA_VIA_PROCESSING):
            # The reporter contract (`POST /api/ext-data/grid-power`) keeps
            # its reporter JWT check here and proxies the insert below.
            payload = body.model_dump(by_alias=True, mode="json")
            return await call_processing(
                settings,
                "extData.query",
                lambda client: client.post("/internal/v1/ext-data/query", payload),
            )
        return await ext_data_service.get_ext_data(body)

    @app.post("/api/ext-data/grid-power")
    async def update_grid_power(
        body: GridPowerRequest,
        request: Request = None,
        claims = Depends(jwt_reporter_only),
        ext_data_service = Injected(ExtDataService),
        settings = Injected(Settings),
    ):
        grid_state = body.grid_power.state
        user_name = get_jwt_username(claims) or claims["sub"]

        if via_processing(FeatureFlag.EXT_DATA_VIA_PROCESSING):
            # The reporter JWT check stays here; Processing resolves the
            # user and inserts the observation. An unknown user answers
            # null, which the legacy route surfaced as a 500.
            result = await call_processing(
                settings,
                "extData.gridPower",
                lambda client: client.post(
                    "/internal/v1/ext-data/grid-power",
                    {"userName": user_name, "gridState": grid_state},
                ),
            )
            if result is None:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Failed to update data state",
                )
            await after_mutation(
                request.app,
                public_event="ext_data_updated", unconditional_public=True,
                refresh_reason="station-change",
            )
            return {"status": "ok"}

        try:
            data_id = await ext_data_service.add_ext_data(
                user_name = user_name,
                grid_state = grid_state
            )
            if data_id is None:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Failed to update data state"
                )

            return {"status": "ok"}

        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error updating grid power: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )

    @app.post("/api/ext-data/create", status_code=status.HTTP_201_CREATED)
    async def create_ext_data(
        body: ExtDataCreateRequest = Body(...),
        request: Request = None,
        claims = Depends(jwt_required),
        ext_data_service = Injected(ExtDataService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.EXT_DATA_VIA_PROCESSING):
            result = await call_mutation(
                settings,
                "extData.create",
                claims,
                request,
                lambda client: client.post(
                    "/internal/v1/ext-data",
                    {
                        "userId": str(body.user_id),
                        "gridState": body.grid_state,
                        "receivedAt": (
                            body.received_at.isoformat()
                            if body.received_at is not None
                            else None
                        ),
                    },
                ),
            )
            await after_mutation(
                request.app,
                public_event="ext_data_updated", unconditional_public=True,
                refresh_reason="station-change",
            )
            return { "status": "ok", "id": result["id"] }

        try:
            data_id = await ext_data_service.add_ext_data_by_user_id(
                user_id    = body.user_id,
                grid_state = body.grid_state,
                date       = body.received_at,
            )

            if data_id is None:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Failed to create ext_data",
                )

            return { "status": "ok", "id": data_id }
        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error creating ext data: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    @app.delete("/api/ext-data/delete/{data_id}")
    async def delete_ext_data(
        data_id: PydanticObjectId = Path(...),
        request: Request = None,
        claims = Depends(jwt_required),
        ext_data_service = Injected(ExtDataService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.EXT_DATA_VIA_PROCESSING):
            await call_mutation(
                settings,
                "extData.delete",
                claims,
                request,
                lambda client: client.delete(f"/internal/v1/ext-data/{data_id}"),
            )
            await after_mutation(
                request.app,
                public_event="ext_data_updated", unconditional_public=True,
                refresh_reason="station-change",
            )
            return {"status": "ok"}

        try:
            success = await ext_data_service.delete_ext_data(data_id)

            if not success:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Ext_data not found or failed to delete",
                )


            return {"status": "ok"}

        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error deleting ext data: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    @app.get("/api/ext-data/{data_id}")
    async def get_ext_data_by_id(
        data_id: PydanticObjectId = Path(...),
        _ = Depends(jwt_required),
        ext_data_service = Injected(ExtDataService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.EXT_DATA_VIA_PROCESSING):
            result = await call_processing(
                settings,
                "extData.get",
                lambda client: client.get(f"/internal/v1/ext-data/{data_id}"),
            )
            if result is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Ext_data not found",
                )
            return result
        try:
            data = await ext_data_service.get_by_id(data_id)

            if not data:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Ext_data not found",
                )

            result = {
                "id": data.id,
                "user": data.user.name if data.user else None,
                "user_id": data.user_id,
                "grid_state": data.grid_state,
                "received_at": data.received_at.isoformat() if data.received_at else None,
            }

            return result

        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Error getting ext data by id: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )
