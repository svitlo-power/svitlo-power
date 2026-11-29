from enum import Enum
from typing import Optional, List, Any
from beanie import PydanticObjectId
from pydantic import BaseModel, ConfigDict, Field, model_validator

from shared.models.localizable_value import LocalizableValue
from shared.models.dashboard_config import (
    LEGACY_YASNO_PROVIDER_NAME,
    LEGACY_YASNO_REGION_NAME,
    OutagesScheduleConfig,
)


class DashboardConfigResponse(BaseModel):
    title: LocalizableValue
    outages_schedule: Optional[OutagesScheduleConfig] = Field(None, alias="outagesSchedule")
    enable_outages_schedule: bool = Field(False, alias="enableOutagesSchedule", exclude=True)
    outages_schedule_queue: Optional[str] = Field(
        None,
        alias="outagesScheduleQueue",
        exclude=True,
    )

    @model_validator(mode="before")
    @classmethod
    def migrate_legacy_outages_schedule(cls, value: Any) -> Any:
        # Preserve flat mobile-client payloads until all supported clients migrate.
        if not isinstance(value, dict):
            return value

        schedule = value.get("outagesSchedule", value.get("outages_schedule"))
        enabled = value.get("enableOutagesSchedule", value.get("enable_outages_schedule"))
        has_legacy_schedule = (
            "enableOutagesSchedule" in value
            or "enable_outages_schedule" in value
            or "outagesScheduleQueue" in value
            or "outages_schedule_queue" in value
        )
        has_new_schedule = "outagesSchedule" in value or "outages_schedule" in value
        if schedule is None and has_legacy_schedule and not has_new_schedule:
            value = dict(value)
            value["outagesSchedule"] = (
                {
                    "enable": True,
                    "region": LEGACY_YASNO_REGION_NAME,
                    "dso": LEGACY_YASNO_PROVIDER_NAME,
                    "queue": value.get("outagesScheduleQueue", value.get("outages_schedule_queue")),
                }
                if enabled
                else {"enable": False, "region": None, "dso": None, "queue": None}
            )
        return value

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )


class SaveDashboardConfigRequest(DashboardConfigResponse):
    ...


class BuildingResponse(BaseModel):
    id: Optional[PydanticObjectId] = None
    name: LocalizableValue
    color: str
    has_bound_station: bool = Field(False, alias="hasBoundStation")
    order: int

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )


class SaveBuildingRequest(BuildingResponse):
    name: LocalizableValue
    color: str = "#FFFFFF"
    station_id: Optional[PydanticObjectId] = Field(None, alias="stationId")
    report_user_ids: List[PydanticObjectId] = Field(None, alias="reportUserIds")
    enabled: bool
    order: int

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )


class PowerLogsRequest(BaseModel):
    start_date: str = Field(None, alias="startDate")
    end_date: str = Field(None, alias="endDate")

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )


class BuildingsSummaryRequest(BaseModel):
    building_ids: List[PydanticObjectId] = Field(alias="buildingIds")

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )

class ChargeSource(str, Enum):
    NONE         = "None"
    GRID         = "Grid"
    GENERATOR    = "Generator"
    SOLAR        = "Solar"
    RECUPERATION = "Recuperation"

class BuildingSummaryResponse(BaseModel):
    id: PydanticObjectId
    is_grid_available: Optional[bool] = Field(None, alias="isGridAvailable")
    grid_availability_pct: Optional[int] = Field(None, alias="gridAvailabilityPct")
    has_mixed_reporter_states: Optional[bool] = Field(None, alias="hasMixedReporterStates")
    is_charging: Optional[bool] = Field(None, alias="isCharging")
    is_discharging: Optional[bool] = Field(None, alias="isDischarging")
    is_offline: Optional[bool] = Field(None, alias="isOffline")
    battery_percent: Optional[float] = Field(None, alias="batteryPercent")
    consumption_power: Optional[str] = Field(
        None, alias="consumptionPower", deprecated="Use consumptionPowerWatts"
    )
    battery_discharge_time: Optional[str] = Field(
        None, alias="batteryDischargeTime", deprecated="Use batteryDischargeTimeSeconds"
    )
    battery_charge_time: Optional[str] = Field(
        None, alias="batteryChargeTime", deprecated="Use batteryChargeTimeSeconds"
    )
    charge_source: Optional[ChargeSource] = Field(ChargeSource.NONE, alias="chargeSource")
    charge_power: Optional[float] = Field(
        None, alias="chargePower", deprecated="Use chargePowerWatts"
    )
    consumption_power_watts: Optional[float] = Field(
        None, alias="consumptionPowerWatts"
    )
    charge_power_watts: Optional[float] = Field(None, alias="chargePowerWatts")
    battery_discharge_time_seconds: Optional[int] = Field(
        None, alias="batteryDischargeTimeSeconds"
    )
    battery_charge_time_seconds: Optional[int] = Field(
        None, alias="batteryChargeTimeSeconds"
    )

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )


class BuildingWithSummaryResponse(BuildingSummaryResponse, BuildingResponse):
    ...


class PeriodResponse(BaseModel):
    start_time: str = Field(alias="startTime")
    end_time: str = Field(alias="endTime")
    is_available: bool = Field(alias="isAvailable")
    duration_seconds: int = Field(alias="durationSeconds")

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )


class PowerLogsResponse(BaseModel):
    periods: List[PeriodResponse]
    total_available_seconds: int = Field(alias="totalAvailableSeconds")
    total_unavailable_seconds: int = Field(alias="totalUnavailableSeconds")
    total_generator_seconds: Optional[int] = Field(None, alias="totalGeneratorSeconds")
    total_seconds: int = Field(alias="totalSeconds")

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )


class EditBuildingResponse(BuildingResponse):
    report_user_ids: List[PydanticObjectId] = Field(None, alias="reportUserIds")
    station_id: Optional[PydanticObjectId] = Field(None, alias="stationId")
    enabled: bool

    model_config = ConfigDict(
        populate_by_name = True,
        from_attributes  = True,
    )


__all__ = [
    "BuildingResponse",
    "ChargeSource",
    "BuildingSummaryResponse",
    "BuildingsSummaryRequest",
    "BuildingWithSummaryResponse",
    "DashboardConfigResponse",
    "EditBuildingResponse",
    "PowerLogsRequest",
    "PeriodResponse",
    "PowerLogsResponse",
    "SaveBuildingRequest",
    "SaveDashboardConfigRequest",
]