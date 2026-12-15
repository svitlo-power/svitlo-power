from datetime import datetime, timezone
from typing import List
from beanie import PydanticObjectId
from fastapi import FastAPI, Depends, HTTPException, Request
from fastapi_injector import Injected
from pydantic import BaseModel, ConfigDict, Field

from app.services import DashboardService
from app.settings import Settings
from app.utils.jwt_dependencies import get_current_jwt_optional, jwt_required
from app.routes.admin_reads import (
    after_mutation,
    call_mutation,
    call_processing,
    get_or_404,
    via_processing,
)
from app.models.api import SaveBuildingRequest, PowerLogsRequest, PowerLogsResponse
from shared.features import FeatureFlag
from shared.models.api.dashboard import (
    BuildingResponse,
    BuildingSummaryResponse,
    BuildingWithSummaryResponse,
    BuildingsSummaryRequest,
    DashboardConfigResponse,
    EditBuildingResponse,
    SaveDashboardConfigRequest,
)
from shared.models.localizable_value import LocalizableValue


def _building_payload(body: SaveBuildingRequest) -> dict:
    """The exact keys the Processing building DTO accepts.

    SaveBuildingRequest inherits BuildingResponse, so a wholesale dump
    carries read-only `id`/`hasBoundStation` the DTO rejects
    (forbidNonWhitelisted). Picking keys explicitly also keeps future
    legacy fields from leaking into the internal contract by accident.
    """
    dump = body.model_dump(by_alias=True, mode="json")
    return {
        key: dump[key]
        for key in ("name", "color", "order", "stationId", "reportUserIds", "enabled")
    }


class LegacyDashboardConfigResponse(BaseModel):
    title: LocalizableValue
    enable_outages_schedule: bool = Field(alias="enableOutagesSchedule")
    outages_schedule_queue: str | None = Field(alias="outagesScheduleQueue")

    model_config = ConfigDict(populate_by_name=True)


def register(app: FastAPI):

    @app.get("/api/dashboard/buildings")
    async def get_buildings(
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
        current_claims: dict | None = Depends(get_current_jwt_optional),
    ) -> List[BuildingResponse]:
        all = current_claims.get("sub", False) is not None if current_claims else False
        if via_processing(FeatureFlag.BUILDINGS_VIA_PROCESSING):
            return await call_processing(
                settings,
                "buildings.list",
                lambda client: client.get(
                    "/internal/v1/buildings", params={"all": str(all).lower()}
                ),
            )
        return await dashboard.get_buildings(all=all)


    @app.post("/api/dashboard/buildings/summary")
    async def get_buildings_summary(
        body: BuildingsSummaryRequest,
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ) -> List[BuildingSummaryResponse]:
        if via_processing(FeatureFlag.BUILDING_SUMMARIES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "buildings.summary",
                lambda client: client.post(
                    "/internal/v1/buildings/summary",
                    {"buildingIds": [str(b) for b in body.building_ids]},
                ),
            )
        return await dashboard.get_buildings_summary(body.building_ids)


    @app.get("/api/buildings/buildings")
    async def get_buildings_data(
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ) -> List[BuildingWithSummaryResponse]:
        if via_processing(FeatureFlag.BUILDING_SUMMARIES_VIA_PROCESSING):
            return await call_processing(
                settings,
                "buildings.withSummary",
                lambda client: client.get("/internal/v1/buildings/with-summary"),
            )
        return await dashboard.get_buildings_with_summary()


    @app.get("/api/buildings/dashboardConfig")
    async def get_legacy_dashboard_config(
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ) -> LegacyDashboardConfigResponse:
        if via_processing(FeatureFlag.DASHBOARD_CONFIG_VIA_PROCESSING):
            # The Processing payload carries the flat legacy fields
            # alongside the nested schedule, so the alias reshapes it
            # without a second call.
            config = await call_processing(
                settings,
                "dashboardConfig.get",
                lambda client: client.get("/internal/v1/dashboard-config"),
            )
            return LegacyDashboardConfigResponse(
                title=config["title"],
                enable_outages_schedule=config["enableOutagesSchedule"],
                outages_schedule_queue=config["outagesScheduleQueue"],
            )
        configs = await dashboard.get_config()
        return LegacyDashboardConfigResponse(
            title=configs.title,
            enable_outages_schedule=configs.enable_outages_schedule,
            outages_schedule_queue=configs.outages_schedule_queue,
        )


    @app.get("/api/dashboard/config")
    async def get_dashboard_config(
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ) -> DashboardConfigResponse:
        if via_processing(FeatureFlag.DASHBOARD_CONFIG_VIA_PROCESSING):
            # The route's response model strips the flat legacy fields,
            # exactly as the legacy serialization excludes them.
            return await call_processing(
                settings,
                "dashboardConfig.get",
                lambda client: client.get("/internal/v1/dashboard-config"),
            )
        return await dashboard.get_config()


    @app.put("/api/dashboard/config")
    async def update_dashboard_config(
        body: SaveDashboardConfigRequest,
        request: Request,
        claims = Depends(jwt_required),
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.DASHBOARD_CONFIG_VIA_PROCESSING):
            # The Processing writes the backing settings and audits the
            # diff; the broadcast, legacy refresh and config-change hint
            # stay here, exactly as DashboardService.save_config ran them.
            dump = body.model_dump(by_alias=True, mode="json")
            payload = {key: dump[key] for key in ("title", "outagesSchedule")}
            result = await call_mutation(
                settings,
                "dashboardConfig.update",
                claims,
                request,
                lambda client: client.put(
                    "/internal/v1/dashboard-config", payload
                ),
            )
            await after_mutation(
                request.app,
                public_event="dashboard_config_updated",
                refresh_reason="config-change",
            )
            return result
        return await dashboard.save_config(body)


    @app.get("/api/dashboard/buildings/{building_id}")
    async def get_building(
        building_id: PydanticObjectId,
        _ = Depends(jwt_required),
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ) -> EditBuildingResponse:
        if via_processing(FeatureFlag.BUILDINGS_VIA_PROCESSING):
            return await get_or_404(
                settings,
                "buildings.get",
                f"/internal/v1/buildings/{building_id}",
                "Building not found",
            )
        building = await dashboard.get_building(building_id)
        if not building:
            raise HTTPException(status_code=404, detail="Building not found")
        return building


    @app.put("/api/dashboard/buildings/{building_id}")
    async def edit_building(
        building_id: PydanticObjectId,
        body: SaveBuildingRequest,
        request: Request,
        claims = Depends(jwt_required),
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.BUILDINGS_VIA_PROCESSING):
            payload = _building_payload(body)
            result = await call_mutation(
                settings,
                "buildings.update",
                claims,
                request,
                lambda client: client.patch(
                    f"/internal/v1/buildings/{building_id}",
                    payload,
                ),
            )
            await after_mutation(
                request.app,
                public_event="buildings_updated",
                refresh_reason="buildings-change",
            )
            return result
        await dashboard.edit_building(building_id, body)
        return { "success": True, "id": str(building_id) }


    @app.post("/api/dashboard/buildings")
    async def create_building(
        body: SaveBuildingRequest,
        request: Request,
        claims = Depends(jwt_required),
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.BUILDINGS_VIA_PROCESSING):
            payload = _building_payload(body)
            result = await call_mutation(
                settings,
                "buildings.create",
                claims,
                request,
                lambda client: client.post(
                    "/internal/v1/buildings",
                    payload,
                ),
            )
            await after_mutation(
                request.app,
                public_event="buildings_updated",
                refresh_reason="buildings-change",
            )
            return result
        building_id = await dashboard.create_building(body)
        return { "success": True, "id": str(building_id) }


    @app.delete("/api/dashboard/buildings/{building_id}")
    async def delete_building(
        building_id: PydanticObjectId,
        request: Request,
        claims = Depends(jwt_required),
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.BUILDINGS_VIA_PROCESSING):
            result = await call_mutation(
                settings,
                "buildings.delete",
                claims,
                request,
                lambda client: client.delete(
                    f"/internal/v1/buildings/{building_id}"
                ),
            )
            await after_mutation(
                request.app,
                public_event="buildings_updated",
                refresh_reason="buildings-change",
            )
            return result
        result = await dashboard.delete_building(building_id)
        return { "success": result, "id": str(building_id) }


    @app.post("/api/dashboard/buildings/{building_id}/power-logs")
    @app.post("/api/buildings/{building_id}/power-logs")
    async def get_building_power_logs(
        building_id: PydanticObjectId,
        body: PowerLogsRequest,
        dashboard = Injected(DashboardService),
        settings = Injected(Settings),
    ) -> PowerLogsResponse:
        try:
            start_date = datetime.fromisoformat(body.start_date.replace("Z", "+00:00"))
            end_date = datetime.fromisoformat(body.end_date.replace("Z", "+00:00"))

            start_date = start_date.replace(tzinfo=timezone.utc) if start_date.tzinfo is None else start_date
            end_date = end_date.replace(tzinfo=timezone.utc) if end_date.tzinfo is None else end_date

            if start_date >= end_date:
                raise HTTPException(status_code=400, detail="startDate must be before endDate")
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Invalid date format: {str(e)}")

        if via_processing(FeatureFlag.POWER_LOGS_VIA_PROCESSING):
            # The Processing answers 404 itself when the building is unknown
            # or has no reporters; `call_processing` passes that status
            # through, so the legacy 404 contract is preserved.
            return await call_processing(
                settings,
                "powerLogs.query",
                lambda client: client.post(
                    f"/internal/v1/buildings/{building_id}/power-logs",
                    {"startDate": body.start_date, "endDate": body.end_date},
                ),
            )

        power_logs = await dashboard.get_power_logs(building_id, start_date, end_date)
        if not power_logs:
            raise HTTPException(status_code=404, detail="Building not found or no power logs available")

        return power_logs
