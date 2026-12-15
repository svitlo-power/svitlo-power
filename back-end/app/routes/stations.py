from fastapi import FastAPI, Depends, Body, HTTPException, Request
from fastapi_injector import Injected

from app.services import StationConnectionsService, StationsService
from app.settings import Settings
from app.routes.admin_reads import (
    after_mutation,
    call_mutation,
    call_processing,
    via_processing,
)
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag


def register(app: FastAPI):

    @app.post("/api/stations/stations")
    async def get_stations(
        _=Depends(jwt_required),
        stations=Injected(StationsService),
        connections=Injected(StationConnectionsService),
        settings=Injected(Settings),
    ):
        if via_processing(FeatureFlag.STATIONS_VIA_PROCESSING):
            return await call_processing(
                settings,
                "stations.list",
                lambda client: client.get("/internal/v1/stations"),
            )
        stations = await stations.get_stations()
        connection_names = {c.id: c.name for c in await connections.get_connections()}

        stations_dict = [
            {
                "id": str(station.id),
                "stationName": station.station_name,
                "stationAlias": station.station_alias,
                "connectionStatus": station.connection_status,
                "gridInterconnectionType": station.grid_interconnection_type,
                "lastUpdateTime": station.last_update_time,
                "batteryCapacity": station.battery_capacity or 0.0,
                "dischargeTargetSoc": station.discharge_target_soc,
                "chargeTargetSoc": station.charge_target_soc,
                "enabled": station.enabled,
                "order": station.order,
                "connectionName": connection_names.get(station.connection_id),
            }
            for station in stations
        ]

        return stations_dict

    @app.put("/api/stations/save")
    async def save_station(
        payload: dict = Body(...),
        request: Request = None,
        claims=Depends(jwt_required),
        stations=Injected(StationsService),
        settings=Injected(Settings),
    ):
        station_id = payload.get("id")
        enabled = payload.get("enabled", False)
        order = payload.get("order", 1)
        battery_capacity = payload.get("batteryCapacity")
        alias = payload.get("alias")
        discharge_target_soc = payload.get("dischargeTargetSoc")
        charge_target_soc = payload.get("chargeTargetSoc")

        if via_processing(FeatureFlag.STATIONS_VIA_PROCESSING):
            # This route takes a raw dict (no Pydantic model to validate
            # against): a missing/non-string id would otherwise produce
            # PATCH /internal/v1/stations/None in Processing's logs.
            if not isinstance(station_id, str) or not station_id:
                raise HTTPException(
                    status_code=404,
                    detail=f"Station {station_id} not found",
                )
            result = await call_mutation(
                settings,
                "stations.update",
                claims,
                request,
                lambda client: client.patch(
                    f"/internal/v1/stations/{station_id}",
                    {
                        "enabled": enabled,
                        "order": order,
                        "batteryCapacity": battery_capacity,
                        "alias": alias,
                        "dischargeTargetSoc": discharge_target_soc,
                        "chargeTargetSoc": charge_target_soc,
                    },
                ),
            )
            await after_mutation(request.app, refresh_reason="station-change")
            return result

        await stations.edit_station(
            station_id,
            enabled,
            order,
            battery_capacity,
            alias,
            discharge_target_soc=discharge_target_soc,
            charge_target_soc=charge_target_soc,
        )

        return {"success": True, "id": station_id }
