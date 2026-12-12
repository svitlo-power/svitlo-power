from fastapi import FastAPI, Depends, Body
from fastapi_injector import Injected

from app.services import StationConnectionsService, StationsService
from app.settings import Settings
from app.routes.admin_reads import call_processing, via_processing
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
        connection_names = {c.id: c.name for c in connections.get_connections()}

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
        _=Depends(jwt_required),
        stations=Injected(StationsService),
    ):
        station_id = payload.get("id")
        enabled = payload.get("enabled", False)
        order = payload.get("order", 1)
        battery_capacity = payload.get("batteryCapacity")
        alias = payload.get("alias")
        discharge_target_soc = payload.get("dischargeTargetSoc")
        charge_target_soc = payload.get("chargeTargetSoc")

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
