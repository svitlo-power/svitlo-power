"""Tests for app/models/api/dashboard.py."""
from datetime import datetime, timezone

import pytest
from beanie import PydanticObjectId
from pydantic import ValidationError

from app.models.api import (
    SaveDashboardConfigRequest,
    DashboardConfigResponse,
    BuildingResponse,
    SaveBuildingRequest,
    EditBuildingResponse,
    PowerLogsRequest,
    BuildingsSummaryRequest,
    ChargeSource,
    BuildingSummaryResponse,
)
from shared.models.localizable_value import LocalizableValue


class TestSaveDashboardConfigRequest:
    def test_nested_outages_schedule(self):
        req = SaveDashboardConfigRequest(
            title=LocalizableValue({"en": "My Dashboard"}),
            outagesSchedule={
                "enable": True,
                "regionId": 25,
                "dsoId": 902,
                "queue": "1.1",
            },
        )

        assert req.outages_schedule.enable is True
        assert req.outages_schedule.region_id == 25
        assert req.outages_schedule.dso_id == 902
        assert req.outages_schedule.queue == "1.1"

    def test_rejects_incomplete_enabled_schedule(self):
        with pytest.raises(ValidationError):
            SaveDashboardConfigRequest(
                title=LocalizableValue({"en": "My Dashboard"}),
                outagesSchedule={"enable": True},
            )

    def test_valid_request(self):
        title = LocalizableValue({"en": "My Dashboard", "uk": "Мій Панель"})
        req = SaveDashboardConfigRequest(
            title=title,
            enableOutagesSchedule=True,
            outagesScheduleQueue="queue1",
        )
        assert req.title.root == {"en": "My Dashboard", "uk": "Мій Панель"}
        assert req.enable_outages_schedule is True
        assert req.outages_schedule_queue == "queue1"

    def test_defaults(self):
        title = LocalizableValue({"en": "Test"})
        req = SaveDashboardConfigRequest(title=title)
        assert req.enable_outages_schedule is False
        assert req.outages_schedule_queue is None


class TestDashboardConfigResponse:
    def test_non_mapping_input_is_not_migrated(self):
        with pytest.raises(ValidationError):
            DashboardConfigResponse.model_validate("not a mapping")

    def test_inherits_from_request(self):
        title = LocalizableValue({"en": "Test"})
        resp = DashboardConfigResponse(title=title)
        assert resp.title.root == {"en": "Test"}

    def test_serializes_nested_schedule_without_legacy_fields(self):
        resp = DashboardConfigResponse(
            title=LocalizableValue({"en": "Test"}),
            outagesSchedule={
                "enable": True,
                "regionId": 25,
                "dsoId": 902,
                "queue": "1.1",
            },
            enableOutagesSchedule=True,
            outagesScheduleQueue="1.1",
        )

        assert resp.model_dump(by_alias=True)["outagesSchedule"] == {
            "enable": True,
            "regionId": 25,
            "dsoId": 902,
            "queue": "1.1",
        }
        assert "enableOutagesSchedule" not in resp.model_dump(by_alias=True)

    def test_preserves_explicit_null_schedule(self):
        resp = DashboardConfigResponse(
            title=LocalizableValue({"en": "Test"}),
            outages_schedule=None,
            enable_outages_schedule=False,
            outages_schedule_queue=None,
        )

        assert resp.outages_schedule is None


class TestBuildingResponse:
    def test_valid_response(self):
        oid = PydanticObjectId()
        name = LocalizableValue({"en": "Building 1"})
        resp = BuildingResponse(
            id=oid,
            name=name,
            color="#FF0000",
            hasBoundStation=True,
            order=1,
        )
        assert resp.id == oid
        assert resp.name.root == {"en": "Building 1"}
        assert resp.color == "#FF0000"
        assert resp.has_bound_station is True
        assert resp.order == 1


class TestSaveBuildingRequest:
    def test_valid_request(self):
        name = LocalizableValue({"en": "Building 1"})
        req = SaveBuildingRequest(
            name=name,
            color="#FF0000",
            stationId=None,
            reportUserIds=[],
            enabled=True,
            order=1,
        )
        assert req.name.root == {"en": "Building 1"}
        assert req.color == "#FF0000"
        assert req.enabled is True
        assert req.order == 1


class TestEditBuildingResponse:
    def test_inherits_from_save_request(self):
        name = LocalizableValue({"en": "Building 1"})
        resp = EditBuildingResponse(
            name=name,
            color="#FF0000",
            stationId=None,
            reportUserIds=[],
            enabled=True,
            order=1,
        )
        assert resp.name.root == {"en": "Building 1"}


class TestPowerLogsRequest:
    def test_valid_request(self):
        req = PowerLogsRequest(startDate="2024-01-01", endDate="2024-01-31")
        assert req.start_date == "2024-01-01"
        assert req.end_date == "2024-01-31"

    def test_defaults(self):
        req = PowerLogsRequest()
        assert req.start_date is None
        assert req.end_date is None


class TestBuildingsSummaryRequest:
    def test_valid_request(self):
        oid = PydanticObjectId()
        req = BuildingsSummaryRequest(buildingIds=[oid])
        assert len(req.building_ids) == 1
        assert req.building_ids[0] == oid

    def test_missing_building_ids_raises_error(self):
        with pytest.raises(ValidationError):
            BuildingsSummaryRequest()


class TestChargeSource:
    def test_none_value(self):
        assert ChargeSource.NONE.value == "None"

    def test_grid_value(self):
        assert ChargeSource.GRID.value == "Grid"

    def test_generator_value(self):
        assert ChargeSource.GENERATOR.value == "Generator"

    def test_solar_value(self):
        assert ChargeSource.SOLAR.value == "Solar"

    def test_recuperation_value(self):
        assert ChargeSource.RECUPERATION.value == "Recuperation"


class TestBuildingSummaryResponse:
    def test_valid_response(self):
        oid = PydanticObjectId()
        resp = BuildingSummaryResponse(
            id=oid,
            isGridAvailable=True,
            gridAvailabilityPct=85,
            hasMixedReporterStates=False,
            isCharging=True,
            isDischarging=False,
            isOffline=False,
            batteryPercent=75.5,
            consumptionPower="2.50",
            batteryDischargeTime="05:30",
            batteryChargeTime="02:00",
            chargeSource=ChargeSource.GRID,
            chargePower=3000.0,
            consumptionPowerWatts=2500.0,
            chargePowerWatts=3000.0,
            batteryDischargeTimeSeconds=19800,
            batteryChargeTimeSeconds=7200,
        )
        assert resp.id == oid
        assert resp.is_grid_available is True
        assert resp.grid_availability_pct == 85
        assert resp.battery_percent == 75.5
        assert resp.consumption_power == "2.50"
        assert resp.charge_source == ChargeSource.GRID
        assert resp.charge_power == 3000.0
        assert resp.consumption_power_watts == 2500.0
        assert resp.charge_power_watts == 3000.0
        assert resp.battery_discharge_time_seconds == 19800
        assert resp.battery_charge_time_seconds == 7200

    def test_new_fields_serialize_under_their_aliases(self):
        oid = PydanticObjectId()
        resp = BuildingSummaryResponse(
            id=oid,
            consumptionPowerWatts=2500.0,
            chargePowerWatts=3000.0,
            batteryDischargeTimeSeconds=19800,
            batteryChargeTimeSeconds=7200,
        )
        data = resp.model_dump(by_alias=True)
        assert data["consumptionPowerWatts"] == 2500.0
        assert data["chargePowerWatts"] == 3000.0
        assert data["batteryDischargeTimeSeconds"] == 19800
        assert data["batteryChargeTimeSeconds"] == 7200

    def test_defaults(self):
        oid = PydanticObjectId()
        resp = BuildingSummaryResponse(id=oid)
        assert resp.is_grid_available is None
        assert resp.grid_availability_pct is None
        assert resp.charge_source == ChargeSource.NONE
        assert resp.consumption_power_watts is None
        assert resp.charge_power_watts is None
        assert resp.battery_discharge_time_seconds is None
        assert resp.battery_charge_time_seconds is None
