"""Tests for dashboard snapshot models."""

from datetime import datetime, timezone
import pytest

from shared.models.dashboard_snapshot import (
    DashboardSnapshot,
    BuildingSnapshot,
    ConfigSnapshot,
)
from shared.models.outages_schedule import (
    DaySchedule,
    DayStatus,
    Slot,
    SlotType,
    UnitSchedule,
)


class TestBuildingSnapshot:
    def test_valid_building(self):
        building = BuildingSnapshot(
            id="507f1f77bcf86cd799439011",
            name={"uk": "Будинок", "en": "Building"},
            color="#FF0000",
            order=1,
            has_bound_station=True,
            is_grid_available=True,
            grid_availability_pct=100,
            has_mixed_reporter_states=False,
            is_charging=False,
            is_discharging=True,
            is_offline=False,
            battery_percent=85.5,
            consumption_power="1.23",
            battery_discharge_time="5:00",
            battery_charge_time="3:00",
            charge_source="Grid",
            charge_power=2.5,
            consumption_power_watts=1230.0,
            charge_power_watts=2500.0,
            battery_discharge_time_seconds=18000,
            battery_charge_time_seconds=10800,
        )
        assert building.id == "507f1f77bcf86cd799439011"
        assert building.has_bound_station is True
        assert building.battery_percent == 85.5
        assert building.name.root == {"uk": "Будинок", "en": "Building"}
        assert building.consumption_power_watts == 1230.0
        assert building.charge_power_watts == 2500.0
        assert building.battery_discharge_time_seconds == 18000
        assert building.battery_charge_time_seconds == 10800

    def test_new_fields_default_to_none(self):
        building = BuildingSnapshot(
            id="507f1f77bcf86cd799439011",
            name={"uk": "Будинок", "en": "Building"},
            color="#FF0000",
            order=1,
            has_bound_station=False,
            charge_source="None",
        )
        assert building.consumption_power_watts is None
        assert building.charge_power_watts is None
        assert building.battery_discharge_time_seconds is None
        assert building.battery_charge_time_seconds is None

    def test_new_fields_serialize_under_their_aliases(self):
        building = BuildingSnapshot(
            id="507f1f77bcf86cd799439011",
            name={"uk": "Будинок", "en": "Building"},
            color="#FF0000",
            order=1,
            has_bound_station=True,
            charge_source="Grid",
            consumption_power_watts=1230.0,
            charge_power_watts=2500.0,
            battery_discharge_time_seconds=18000,
            battery_charge_time_seconds=10800,
        )
        data = building.model_dump(by_alias=True)
        assert data["consumptionPowerWatts"] == 1230.0
        assert data["chargePowerWatts"] == 2500.0
        assert data["batteryDischargeTimeSeconds"] == 18000
        assert data["batteryChargeTimeSeconds"] == 10800

    def test_invalid_id_rejected(self):
        with pytest.raises(ValueError):
            BuildingSnapshot(
                id="invalid-id",
                name={"uk": "Будинок", "en": "Building"},
                color="#FF0000",
                order=1,
                has_bound_station=False,
                charge_source="None",
            )


class TestConfigSnapshot:
    def test_valid_config(self):
        config = ConfigSnapshot(
            title={"uk": "Панель", "en": "Dashboard"},
            outages_schedule={
                "enable": True,
                "region_id": 25,
                "dso_id": 902,
                "queue": "queue1",
            },
        )
        assert config.title.root == {"uk": "Панель", "en": "Dashboard"}
        assert config.outages_schedule.enable is True
        assert config.model_dump(by_alias=True)["outagesSchedule"]["regionId"] == 25

    def test_config_without_schedule(self):
        config = ConfigSnapshot(
            title={"uk": "Панель", "en": "Dashboard"},
            outages_schedule=None,
        )
        assert config.outages_schedule is None


class TestDashboardSnapshot:
    def test_outage_schedules_use_shared_models(self):
        now = datetime(2026, 10, 31, tzinfo=timezone.utc)
        unit = UnitSchedule(
            days=[
                DaySchedule(
                    slots=[Slot(start=0, end=60, type=SlotType.Definite)],
                    date=now,
                    status=DayStatus.ScheduleApplies,
                )
            ],
            updatedOn=now,
        )
        snapshot = DashboardSnapshot(
            epoch=1700000000000,
            version=1,
            generated_at=now,
            buildings=[],
            config=ConfigSnapshot(title={"uk": "Панель", "en": "Dashboard"}),
            outages_schedules={"queue1": unit},
        )

        assert snapshot.outages_schedules["queue1"] is unit

    def test_valid_snapshot(self):
        snapshot = DashboardSnapshot(
            epoch=1700000000000,
            version=1,
            generated_at=datetime(2026, 10, 31, 18, 0, 0, tzinfo=timezone.utc),
            buildings=[
                BuildingSnapshot(
                    id="507f1f77bcf86cd799439011",
                    name={"uk": "Будинок", "en": "Building"},
                    color="#FF0000",
                    order=1,
                    has_bound_station=False,
                    charge_source="None",
                )
            ],
            config=ConfigSnapshot(
                title={"uk": "Панель", "en": "Dashboard"},
                outages_schedule=None,
            ),
            outages_schedules={},
        )
        assert snapshot.epoch == 1700000000000
        assert snapshot.version == 1
        assert len(snapshot.buildings) == 1

    def test_snapshot_serialization(self):
        snapshot = DashboardSnapshot(
            epoch=1700000000000,
            version=1,
            generated_at=datetime(2026, 10, 31, 18, 0, 0, tzinfo=timezone.utc),
            buildings=[],
            config=ConfigSnapshot(
                title={"uk": "Панель", "en": "Dashboard"},
                outages_schedule=None,
            ),
            outages_schedules={},
        )
        data = snapshot.model_dump(by_alias=True)
        assert data["epoch"] == 1700000000000
        assert data["version"] == 1
        assert data["generatedAt"] == datetime(2026, 10, 31, 18, 0, 0, tzinfo=timezone.utc)

    def test_snapshot_json_serialization(self):
        snapshot = DashboardSnapshot(
            epoch=1700000000000,
            version=1,
            generated_at=datetime(2026, 10, 31, 18, 0, 0, tzinfo=timezone.utc),
            buildings=[],
            config=ConfigSnapshot(
                title={"uk": "Панель", "en": "Dashboard"},
                outages_schedule=None,
            ),
            outages_schedules={},
        )
        json_str = snapshot.model_dump_json()
        assert "1700000000000" in json_str
        assert "cache:dashboard" not in json_str
