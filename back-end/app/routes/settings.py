from typing import Dict, List, Optional, Union
from fastapi import FastAPI, Depends, HTTPException, status, Query, Request
from fastapi_injector import Injected

from shared.services.settings.service import SettingsService
from app.settings import Settings
from app.routes.admin_reads import (
    call_mutation,
    call_processing,
    get_or_404,
    via_processing,
)
from app.utils.jwt_dependencies import jwt_required
from app.models.api import (
    SettingsGroupedResponse,
    CategorySettingsResponse,
    SettingResponse,
    SettingUpdateRequest,
    SettingBulkUpdateRequest
)
from shared.features import FeatureFlag


async def notify_settings_changed(app: FastAPI) -> None:
    """Tell Processing that settings changed.

    Settings feed the snapshot (the dashboard title, the outage schedule
    region/provider/queue and the estimate window), so a write has to rebuild
    it. The legacy producer refreshed inline; after the cutover Processing owns
    the snapshot and can only be reached through the trigger channel.

    This deliberately emits `settings-change` and never `config-change`. The
    latter belongs to `DashboardService.save_config`, which owns the dashboard
    config form; keeping them distinct means a metric or log can tell an admin
    editing a raw setting from one saving that form, even though both end up
    writing the same underlying settings.

    Best effort by design: `notify_data_changed` swallows its own errors, and a
    missing injector (a bare app in a test) must not fail the write either.
    """
    from app.state import get_injector
    from app.services.dashboard_snapshot.service import DashboardSnapshotService

    injector = get_injector(app)
    if injector is None:
        return
    snapshot_service = injector.get(DashboardSnapshotService)
    await snapshot_service.notify_data_changed("settings-change")


async def reject_read_only_setting_update(settings_service: SettingsService, key: str):
    setting = await settings_service.get_setting(key)
    if setting is not None and not setting.editable:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Setting '{key}' is read-only",
        )


def register(app: FastAPI):

    @app.get("/api/settings", response_model=SettingsGroupedResponse)
    async def get_all_settings(
        current_user = Depends(jwt_required),
        settings_service: SettingsService = Injected(SettingsService),
        settings = Injected(Settings),
        keys: Optional[List[str]] = Query(None),
    ):
        """Get all settings grouped by category, optionally filtered by keys."""
        # if not current_user.is_admin:
        #     raise HTTPException(
        #         status_code=status.HTTP_403_FORBIDDEN,
        #         detail="Admin access required"
        #     )

        if isinstance(keys, list):
            # FastAPI may parse a single comma-separated value as one list element
            if len(keys) == 1 and "," in keys[0]:
                keys_list = keys[0].split(",")
            else:
                keys_list = keys
        else:
            keys_list = None

        if via_processing(FeatureFlag.SETTINGS_VIA_PROCESSING):
            # Only the reads move; the writes below (single + bulk, with
            # their snapshot-refresh notification) stay on the back-end
            # until 6.2b.
            params = {"keys": keys_list} if keys_list else None
            return await call_processing(
                settings,
                "settings.list",
                lambda client: client.get("/internal/v1/settings", params=params),
            )

        grouped = await settings_service.get_settings_grouped_by_category(keys=keys_list)
        result = {}
        for category_id, data in grouped.items():
            category = data["category"]
            result[category_id] = CategorySettingsResponse(
                id=category_id,
                label=category.label,
                settings=[
                    SettingResponse.from_model(setting)
                    for setting in data["settings"]
                ],
            )

        return SettingsGroupedResponse(categories=result)


    @app.get("/api/settings/{key}", response_model=SettingResponse)
    async def get_setting(
        key: str,
        current_user=Depends(jwt_required),
        settings_service: SettingsService = Injected(SettingsService),
        settings = Injected(Settings),
    ):
        """Get a single setting by key."""
        # if not current_user.is_admin:
        #     raise HTTPException(
        #         status_code=status.HTTP_403_FORBIDDEN,
        #         detail="Admin access required"
        #     )

        if via_processing(FeatureFlag.SETTINGS_VIA_PROCESSING):
            return await get_or_404(
                settings,
                "settings.get",
                f"/internal/v1/settings/{key}",
                f"Setting '{key}' not found",
            )

        setting = await settings_service.get_setting(key)
        if not setting:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Setting '{key}' not found"
            )
        
        return SettingResponse.from_model(setting)


    @app.put("/api/settings/{key}", response_model=SettingResponse)
    async def update_setting(
        key: str,
        request: SettingUpdateRequest,
        http_request: Request,
        current_user=Depends(jwt_required),
        settings_service: SettingsService = Injected(SettingsService),
        settings = Injected(Settings),
    ):
        """Update a setting value."""
        # if not current_user.is_admin:
        #     raise HTTPException(
        #         status_code=status.HTTP_403_FORBIDDEN,
        #         detail="Admin access required"
        #     )

        if via_processing(FeatureFlag.SETTINGS_VIA_PROCESSING):
            # The Processing enforces the read-only 409 and the 404; the
            # snapshot hint stays here, as the legacy route emits it.
            result = await call_mutation(
                settings,
                "settings.update",
                current_user,
                http_request,
                lambda client: client.put(
                    f"/internal/v1/settings/{key}",
                    {"value": request.value},
                ),
            )
            await notify_settings_changed(http_request.app)
            return result

        await reject_read_only_setting_update(settings_service, key)
        setting = await settings_service.set_value(key, request.value)
        if not setting:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Setting '{key}' not found"
            )
        await notify_settings_changed(http_request.app)
        
        return SettingResponse.from_model(setting)


    @app.post("/api/settings/bulk", response_model=Dict[str, bool])
    async def bulk_update_settings(
        request: SettingBulkUpdateRequest,
        http_request: Request,
        current_user=Depends(jwt_required),
        settings_service: SettingsService = Injected(SettingsService),
        settings = Injected(Settings),
    ):
        """Bulk update multiple settings."""
        # if not current_user.is_admin:
        #     raise HTTPException(
        #         status_code=status.HTTP_403_FORBIDDEN,
        #         detail="Admin access required"
        #     )

        if via_processing(FeatureFlag.SETTINGS_VIA_PROCESSING):
            results = await call_mutation(
                settings,
                "settings.bulk",
                current_user,
                http_request,
                lambda client: client.post(
                    "/internal/v1/settings/bulk",
                    {"updates": request.updates},
                ),
            )
            if any(results.values()):
                await notify_settings_changed(http_request.app)
            return results

        for key in request.updates:
            await reject_read_only_setting_update(settings_service, key)
        results = await settings_service.bulk_update(request.updates)
        # One hint covers the whole batch: Processing re-reads every setting, so
        # N notifications would only coalesce into the same single build.
        if any(results.values()):
            await notify_settings_changed(http_request.app)
        return results
