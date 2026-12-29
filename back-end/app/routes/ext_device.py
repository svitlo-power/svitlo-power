import logging
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi_injector import Injected

from app.models.api import DevicePingRequest
from app.settings import Settings
from app.routes.admin_reads import after_mutation, call_processing, via_processing
from app.utils.jwt_dependencies import get_jwt_username, jwt_reporter_only
from app.services import IExtDeviceService
from app.models.api import ExtDeviceResponse
from shared.features import FeatureFlag


logger = logging.getLogger(__name__)


def register(app: FastAPI):

    @app.get("/api/ext-device", response_model=list[ExtDeviceResponse])
    async def get_devices(
        ext_device_service = Injected(IExtDeviceService),
        settings = Injected(Settings),
    ):
        if via_processing(FeatureFlag.EXT_DEVICES_VIA_PROCESSING):
            # The legacy list route is anonymous; the Processing route is
            # token-guarded, but the back-end remains the only caller and
            # forwards its own configured token, so the public contract is
            # unchanged. The device-facing ping POST stays on the back-end.
            return await call_processing(
                settings,
                "extDevices.list",
                lambda client: client.get("/internal/v1/ext-devices"),
            )
        try:
            return await ext_device_service.get_all_devices()
        except Exception as e:
            logger.error(f"Error getting devices: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )


    @app.post("/api/ext-device/ping")
    async def device_ping(
        body: DevicePingRequest,
        request: Request = None,
        claims = Depends(jwt_reporter_only),
        ext_device_service = Injected(IExtDeviceService),
        settings = Injected(Settings),
    ):
        user_name = get_jwt_username(claims) or claims["sub"]

        if via_processing(FeatureFlag.EXT_DEVICES_VIA_PROCESSING):
            # The reporter JWT check stays here; Processing upserts the
            # device and applies the grid-state transition. An unknown user
            # answers null and the legacy route still answers ok.
            result = await call_processing(
                settings,
                "extDevices.ping",
                lambda client: client.post(
                    "/internal/v1/ext-devices/ping",
                    {
                        "userName": user_name,
                        "macAddress": body.mac_address,
                        "fwVersion": body.fw_version,
                        "fsVersion": body.fs_version,
                        "uptime": body.uptime,
                    },
                ),
            )
            if result is not None:
                await after_mutation(
                    request.app, private_event="ext_device_updated"
                )
                if result.get("stateChanged"):
                    await after_mutation(
                        request.app,
                        public_event="ext_data_updated", unconditional_public=True,
                        refresh_reason="station-change",
                    )
            return {"status": "ok"}

        try:
            await ext_device_service.process_ping_request(body, user_name)
            return {"status": "ok"}
        except Exception as e:
            logger.error(f"Error receiving ping: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )
