from beanie import PydanticObjectId
from fastapi import FastAPI, Depends, HTTPException, Request
from fastapi_injector import Injected
from typing import List

from app.models.api import (
    CreateStationConnectionRequest,
    UpdateStationConnectionRequest,
    StationConnectionResponse,
    StationConnectionDefaultsResponse,
)
from app.repositories import IStationsRepository
from app.routes.admin_reads import call_mutation, call_processing, via_processing
from app.services import StationConnectionsService
from app.settings import Settings
from app.utils.jwt_dependencies import jwt_required
from shared.features import FeatureFlag


def register(app: FastAPI):

    @app.get("/api/station-connections", response_model=List[StationConnectionResponse])
    async def get_connections(
        _ = Depends(jwt_required),
        connections = Injected(StationConnectionsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING):
            # The route's response model strips `appSecret`/`password`,
            # exactly as the legacy serialization excludes them.
            return await call_processing(
                settings,
                "stationConnections.list",
                lambda client: client.get("/internal/v1/station-connections"),
            )
        return await connections.get_connections()


    @app.get("/api/station-connections/defaults", response_model=StationConnectionDefaultsResponse)
    async def get_connection_defaults(
        _ = Depends(jwt_required),
        settings = Injected(Settings),
    ):
        return StationConnectionDefaultsResponse(base_url=settings.DEYE_BASE_URL)


    @app.post("/api/station-connections")
    async def create_connection(
        body: CreateStationConnectionRequest,
        request: Request = None,
        claims = Depends(jwt_required),
        connections = Injected(StationConnectionsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING):
            return await call_mutation(
                settings,
                "stationConnections.create",
                claims,
                request,
                lambda client: client.post(
                    "/internal/v1/station-connections",
                    {
                        "name": body.name,
                        "baseUrl": body.base_url,
                        "appId": body.app_id,
                        "appSecret": body.app_secret,
                        "email": body.email,
                        "password": body.password,
                        "syncStationsOnPoll": body.sync_stations_on_poll,
                    },
                ),
            )

        connection = await connections.create_connection(
            name                  = body.name,
            base_url              = body.base_url,
            app_id                = body.app_id,
            app_secret            = body.app_secret,
            email                 = body.email,
            password              = body.password,
            sync_stations_on_poll = body.sync_stations_on_poll,
        )
        return { "success": True, "id": str(connection.id) }


    @app.put("/api/station-connections/{connection_id}")
    async def update_connection(
        connection_id: PydanticObjectId,
        body: UpdateStationConnectionRequest,
        request: Request = None,
        claims = Depends(jwt_required),
        connections = Injected(StationConnectionsService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING):
            return await call_mutation(
                settings,
                "stationConnections.update",
                claims,
                request,
                lambda client: client.put(
                    f"/internal/v1/station-connections/{connection_id}",
                    {
                        "name": body.name,
                        "baseUrl": body.base_url,
                        "appId": body.app_id,
                        "appSecret": body.app_secret,
                        "email": body.email,
                        "password": body.password,
                        "syncStationsOnPoll": body.sync_stations_on_poll,
                    },
                ),
            )

        try:
            await connections.update_connection(
                connection_id         = connection_id,
                name                  = body.name,
                base_url              = body.base_url,
                app_id                = body.app_id,
                email                 = body.email,
                sync_stations_on_poll = body.sync_stations_on_poll,
                app_secret            = body.app_secret or None,
                password              = body.password or None,
            )
        except ValueError:
            raise HTTPException(status_code=404, detail="Connection not found")
        return { "success": True, "id": str(connection_id) }


    @app.delete("/api/station-connections/{connection_id}")
    async def delete_connection(
        connection_id: PydanticObjectId,
        request: Request = None,
        claims = Depends(jwt_required),
        connections = Injected(StationConnectionsService),
        stations = Injected(IStationsRepository),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.STATION_CONNECTIONS_VIA_PROCESSING):
            return await call_mutation(
                settings,
                "stationConnections.delete",
                claims,
                request,
                lambda client: client.delete(
                    f"/internal/v1/station-connections/{connection_id}"
                ),
            )

        stations_count = await stations.count_by_connection(connection_id)
        if stations_count > 0:
            raise HTTPException(
                status_code=409,
                detail=f"Connection is used by {stations_count} station(s)",
            )
        await connections.delete_connection(connection_id)
        return { "success": True, "id": str(connection_id) }
