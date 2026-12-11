import logging
from fastapi import Depends, FastAPI, HTTPException, status
from fastapi_injector import Injected

from app.models.api import DevicePingRequest
from app.settings import Settings
from app.routes.admin_reads import call_processing, via_processing
from app.utils.jwt_dependencies import jwt_reporter_only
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
        claims = Depends(jwt_reporter_only),
        ext_device_service = Injected(IExtDeviceService),
    ):
        user_name = claims["sub"]

        try:
            await ext_device_service.process_ping_request(body, user_name)
            return {"status": "ok"}
        except Exception as e:
            logger.error(f"Error receiving ping: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )
