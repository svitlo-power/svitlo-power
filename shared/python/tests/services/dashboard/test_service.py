"""Tests for shared/services/dashboard/service.py."""
from datetime import datetime, timezone, timedelta
from unittest.mock import AsyncMock, MagicMock

import pytest
from beanie import PydanticObjectId

from shared.services.dashboard import ReadOnlyDashboardService
from shared.models import (
    BuildingResponse,
    BuildingSummaryResponse,
    DashboardConfigResponse,
    ChargeSource,
)
from shared.models.building import Building
from shared.models.localizable_value import LocalizableValue
from shared.models.station import Station
from shared.models.station_data import StationData
from shared.models.ext_data import ExtData
from shared.models.user import User


class TestReadOnlyDashboardServiceInit:
    def test_init_stores_dependencies(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()
        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)

        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        assert service._dashboard is mock_dashboard_repo
        assert service._ext_data is mock_ext_data_repo
        assert service._stations is mock_stations_repo
        assert service._stations_data is mock_stations_data_repo
        assert service._users is mock_users_repo


class TestReadOnlyDashboardServiceGetConfig:
    @pytest.mark.asyncio
    async def test_get_config_returns_response(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        mock_settings.get_localizable_text = AsyncMock(
            return_value=LocalizableValue({"en": "My Dashboard"})
        )
        mock_settings.get_boolean = AsyncMock(return_value=True)
        mock_settings.get_value = AsyncMock(side_effect=["Kyiv", "Yasno"])
        mock_settings.get_text = AsyncMock(return_value="queue1")
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_config()
        assert isinstance(result, DashboardConfigResponse)
        assert result.enable_outages_schedule is True
        assert result.outages_schedule_queue == "queue1"
        assert result.outages_schedule.region_id == "Kyiv"
        assert result.outages_schedule.dso_id == "Yasno"

    @pytest.mark.asyncio
    async def test_incomplete_enabled_schedule_is_returned_disabled(self):
        settings = AsyncMock()
        settings.get_localizable_text = AsyncMock(
            return_value=LocalizableValue({"en": "Dashboard"})
        )
        settings.get_boolean = AsyncMock(return_value=True)
        settings.get_value = AsyncMock(side_effect=[None, "Yasno"])
        settings.get_text = AsyncMock(return_value="")
        service = ReadOnlyDashboardService(
            MagicMock(),
            MagicMock(),
            MagicMock(),
            MagicMock(),
            MagicMock(),
            MagicMock(),
            settings,
        )

        response = await service.get_config()

        assert response.outages_schedule.enable is False
        assert response.enable_outages_schedule is False

    @pytest.mark.asyncio
    async def test_get_config_normalizes_numeric_string_ids(self):
        settings = AsyncMock()
        settings.get_localizable_text = AsyncMock(
            return_value=LocalizableValue({"en": "Dashboard"})
        )
        settings.get_boolean = AsyncMock(return_value=True)
        settings.get_value = AsyncMock(side_effect=["25", "902"])
        settings.get_text = AsyncMock(return_value="1.1")
        service = ReadOnlyDashboardService(
            MagicMock(),
            MagicMock(),
            MagicMock(),
            MagicMock(),
            MagicMock(),
            MagicMock(),
            settings,
        )

        response = await service.get_config()

        assert response.outages_schedule.region_id == 25
        assert response.outages_schedule.dso_id == 902


class TestReadOnlyDashboardServiceProcessBuilding:
    def test_process_building_returns_response(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()
        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)

        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)

        building = Building(
            name=LocalizableValue({"en": "Building 1"}),
            color="#FF0000",
            enabled=True,
            order=1,
        )
        result = service._process_building(building)
        assert isinstance(result, BuildingResponse)
        assert result.name.root == {"en": "Building 1"}
        assert result.color == "#FF0000"
        assert result.has_bound_station is False
        assert result.order == 1


class TestReadOnlyDashboardServiceGetBuildings:
    @pytest.mark.asyncio
    async def test_get_buildings_returns_list(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        buildings = [
            Building(name=LocalizableValue({"en": "B1"}), color="#FF0000", enabled=True, order=1),
            Building(name=LocalizableValue({"en": "B2"}), color="#00FF00", enabled=True, order=2),
        ]
        mock_dashboard_repo.get_buildings = AsyncMock(return_value=buildings)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_buildings(all=True)
        assert len(result) == 2
        assert isinstance(result[0], BuildingResponse)
        assert result[0].name.root == {"en": "B1"}


class TestReadOnlyDashboardServiceGetBuilding:
    @pytest.mark.asyncio
    async def test_get_building_returns_edit_response(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        building = Building(
            name=LocalizableValue({"en": "Building 1"}),
            color="#FF0000",
            enabled=True,
            order=1,
        )
        mock_dashboard_repo.get_building = AsyncMock(return_value=building)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_building(PydanticObjectId())
        assert result is not None
        assert result.name.root == {"en": "Building 1"}

    @pytest.mark.asyncio
    async def test_get_building_not_found_returns_none(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        mock_dashboard_repo.get_building = AsyncMock(return_value=None)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_building(PydanticObjectId())
        assert result is None


class TestReadOnlyDashboardServiceGetBuildingsSummary:
    @pytest.mark.asyncio
    async def test_get_buildings_summary(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        building = Building(
            name=LocalizableValue({"en": "Building 1"}),
            color="#FF0000",
            enabled=True,
            order=1,
        )
        mock_dashboard_repo.get_buildings = AsyncMock(return_value=[building])

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_buildings_summary([PydanticObjectId()])
        assert len(result) == 1
        assert isinstance(result[0], BuildingSummaryResponse)


class TestReadOnlyDashboardServiceGetPowerLogs:
    @pytest.mark.asyncio
    async def test_get_power_logs_building_not_found(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        mock_dashboard_repo.get_building = AsyncMock(return_value=None)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_power_logs(PydanticObjectId(), datetime.now(timezone.utc), datetime.now(timezone.utc))
        assert result is None

    @pytest.mark.asyncio
    async def test_get_power_logs_no_report_users(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        building = Building(
            name=LocalizableValue({"en": "Building 1"}),
            color="#FF0000",
            enabled=True,
            order=1,
        )
        mock_dashboard_repo.get_building = AsyncMock(return_value=building)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_power_logs(PydanticObjectId(), datetime.now(timezone.utc), datetime.now(timezone.utc))
        assert result is None


class TestReadOnlyDashboardServiceComputeTotalGeneratorTime:
    @pytest.mark.asyncio
    async def test_compute_total_generator_time_no_data(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        mock_stations_data_repo.get_full_station_data_range = AsyncMock(return_value=[])

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._compute_total_generator_time("station_id", datetime.now(timezone.utc), datetime.now(timezone.utc))
        assert result == 0

    @pytest.mark.asyncio
    async def test_compute_total_generator_time_with_data(self):
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station_id = PydanticObjectId()
        data = [
            StationData(
                station_id=station_id,
                last_update_time=now - timedelta(minutes=30),
                charge_power=-300,
                generation_power=100,
                wire_power=0,
            ),
            StationData(
                station_id=station_id,
                last_update_time=now,
                charge_power=-300,
                generation_power=100,
                wire_power=0,
            ),
        ]
        mock_stations_data_repo.get_full_station_data_range = AsyncMock(return_value=data)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._compute_total_generator_time("station_id", now - timedelta(minutes=30), now)
        assert result > 0


class TestReadOnlyDashboardServiceProcessBuildingSummary:
    @pytest.mark.asyncio
    async def test_process_building_summary_with_station(self):
        """Test _process_building_summary with station data."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ONLINE"
        station.battery_capacity = 500.0

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = []
        building.order = 1

        station_data = StationData(
            station_id=station.id,
            battery_soc=85.0,
            charge_power=-300.0,
            discharge_power=0.0,
            consumption_power=50.0,
            generation_power=100.0,
            wire_power=0.0,
            last_update_time=now,
        )

        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=station_data)
        mock_stations_data_repo.get_assumed_connection_status = AsyncMock(return_value="ONLINE")
        mock_stations_data_repo.get_station_data_average_column = AsyncMock(return_value=1504.9411764705883)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)
        assert isinstance(result, BuildingSummaryResponse)
        assert result.is_charging is True
        assert result.battery_percent == 85.0
        # Consumption power is the latest reading, not the rolling average.
        assert result.consumption_power_watts == 50
        assert result.consumption_power == "0.05"
        assert result.charge_power_watts == 300

    @pytest.mark.asyncio
    async def test_process_building_summary_with_report_users(self):
        """Test _process_building_summary with report users."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ONLINE"
        station.battery_capacity = 500.0

        user1 = MagicMock()
        user1.id = PydanticObjectId()
        user2 = MagicMock()
        user2.id = PydanticObjectId()

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = [user1, user2]

        ext_data1 = ExtData(user_id=user1.id, grid_state=True, received_at=now)
        ext_data2 = ExtData(user_id=user2.id, grid_state=False, received_at=now)

        mock_ext_data_repo.get_last_ext_data_by_user_id = AsyncMock(side_effect=[ext_data1, ext_data2])
        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=None)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)
        assert isinstance(result, BuildingSummaryResponse)
        assert result.is_grid_available is True
        assert result.grid_availability_pct == 50
        assert result.has_mixed_reporter_states is True

    @pytest.mark.asyncio
    async def test_process_building_summary_no_station(self):
        """Test _process_building_summary without station."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = None
        building.report_users = []

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)
        assert isinstance(result, BuildingSummaryResponse)

    @pytest.mark.asyncio
    async def test_process_building_summary_discharging(self):
        """Test _process_building_summary with discharging station."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ONLINE"
        station.battery_capacity = 500.0

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = []

        station_data = StationData(
            station_id=station.id,
            battery_soc=85.0,
            charge_power=0.0,
            discharge_power=300.0,
            consumption_power=50.0,
            generation_power=0.0,
            wire_power=0.0,
            last_update_time=now,
        )

        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=station_data)
        mock_stations_data_repo.get_assumed_connection_status = AsyncMock(return_value="ONLINE")
        mock_stations_data_repo.get_station_data_average_column = AsyncMock(return_value=50.0)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)
        assert isinstance(result, BuildingSummaryResponse)
        assert result.is_discharging is True

    @pytest.mark.asyncio
    async def test_consumption_power_uses_latest_reading_not_average(self):
        """Consumption power is the latest sample; the average is only for the estimate."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ONLINE"
        station.battery_capacity = 500.0

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = []

        station_data = StationData(
            station_id=station.id,
            battery_soc=85.0,
            charge_power=0.0,
            discharge_power=300.0,
            consumption_power=1234.0,
            generation_power=0.0,
            wire_power=0.0,
            last_update_time=now,
        )

        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=station_data)
        mock_stations_data_repo.get_assumed_connection_status = AsyncMock(return_value="ONLINE")
        # A very different average proves the two sources are not conflated.
        mock_stations_data_repo.get_station_data_average_column = AsyncMock(return_value=600.0)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)

        assert result.consumption_power_watts == 1234
        assert result.consumption_power == "1.23"

    @pytest.mark.asyncio
    async def test_discharge_estimate_uses_average_not_latest(self):
        """The discharge estimate keeps the rolling average as its input."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ONLINE"
        station.battery_capacity = 500.0
        # A MagicMock attribute would leak into the target-SOC arithmetic.
        station.discharge_target_soc = None

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = []

        station_data = StationData(
            station_id=station.id,
            battery_soc=85.0,
            charge_power=0.0,
            discharge_power=300.0,
            consumption_power=1234.0,
            generation_power=0.0,
            wire_power=0.0,
            last_update_time=now,
        )

        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=station_data)
        mock_stations_data_repo.get_assumed_connection_status = AsyncMock(return_value="ONLINE")
        mock_stations_data_repo.get_station_data_average_column = AsyncMock(return_value=600.0)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)

        assert result.battery_discharge_time_seconds is not None
        # 500 kWh capacity, 85% SOC, 10% target, 600 W average.
        assert result.battery_discharge_time_seconds == int(
            (500 * (85 - 10) / 100) / 0.6 * 3600
        )

    @pytest.mark.asyncio
    async def test_process_building_summary_offline(self):
        """Test _process_building_summary with offline station."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ALL_OFFLINE"
        station.battery_capacity = 500.0

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = []

        station_data = StationData(
            station_id=station.id,
            battery_soc=85.0,
            charge_power=0.0,
            discharge_power=0.0,
            consumption_power=50.0,
            generation_power=0.0,
            wire_power=0.0,
            last_update_time=now,
        )

        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=station_data)
        mock_stations_data_repo.get_assumed_connection_status = AsyncMock(return_value="ONLINE")
        mock_stations_data_repo.get_station_data_average_column = AsyncMock(return_value=50.0)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)
        assert isinstance(result, BuildingSummaryResponse)
        assert result.is_offline is True

    @pytest.mark.asyncio
    async def test_process_building_summary_assumed_offline(self):
        """Test _process_building_summary with assumed offline status."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ONLINE"
        station.battery_capacity = 500.0

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = []

        station_data = StationData(
            station_id=station.id,
            battery_soc=85.0,
            charge_power=0.0,
            discharge_power=0.0,
            consumption_power=50.0,
            generation_power=0.0,
            wire_power=0.0,
            last_update_time=now,
        )

        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=station_data)
        mock_stations_data_repo.get_assumed_connection_status = AsyncMock(return_value="OFFLINE")
        mock_stations_data_repo.get_station_data_average_column = AsyncMock(return_value=50.0)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)
        assert isinstance(result, BuildingSummaryResponse)
        assert result.is_offline is True

    @pytest.mark.asyncio
    async def test_process_building_summary_charging_generator(self):
        """Test _process_building_summary with generator charge source."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ONLINE"
        station.battery_capacity = 500.0

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = []

        station_data = StationData(
            station_id=station.id,
            battery_soc=85.0,
            charge_power=-300.0,
            discharge_power=0.0,
            consumption_power=50.0,
            generation_power=100.0,
            wire_power=0.0,
            last_update_time=now,
        )

        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=station_data)
        mock_stations_data_repo.get_assumed_connection_status = AsyncMock(return_value="ONLINE")
        mock_stations_data_repo.get_station_data_average_column = AsyncMock(return_value=50.0)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)
        assert isinstance(result, BuildingSummaryResponse)
        assert result.charge_source == ChargeSource.GENERATOR

    @pytest.mark.asyncio
    async def test_process_building_summary_charging_recuperation(self):
        """Test _process_building_summary with recuperation charge source."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        station = MagicMock()
        station.id = PydanticObjectId()
        station.connection_status = "ONLINE"
        station.battery_capacity = 500.0

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = []

        station_data = StationData(
            station_id=station.id,
            battery_soc=85.0,
            charge_power=-300.0,
            discharge_power=0.0,
            consumption_power=50.0,
            generation_power=0.0,
            wire_power=0.0,
            last_update_time=now,
        )

        mock_stations_data_repo.get_last_station_data = AsyncMock(return_value=station_data)
        mock_stations_data_repo.get_assumed_connection_status = AsyncMock(return_value="ONLINE")
        mock_stations_data_repo.get_station_data_average_column = AsyncMock(return_value=50.0)

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service._process_building_summary(building, 25)
        assert isinstance(result, BuildingSummaryResponse)
        assert result.charge_source == ChargeSource.RECUPERATION


class TestReadOnlyDashboardServiceGetBuildingsWithSummary:
    @pytest.mark.asyncio
    async def test_get_buildings_with_summary(self):
        """Test get_buildings_with_summary returns buildings with summary."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        building = MagicMock()
        building.id = PydanticObjectId()
        building.name = LocalizableValue({"en": "Building 1"})
        building.color = "#FF0000"
        building.station = None
        building.report_users = []
        building.order = 1

        mock_dashboard_repo.get_buildings = AsyncMock(return_value=[building])

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_buildings_with_summary()
        assert len(result) == 1


class TestReadOnlyDashboardServiceGetPowerLogsWithData:
    @pytest.mark.asyncio
    async def test_get_power_logs_with_events(self):
        """Test get_power_logs with actual events."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        start_date = now - timedelta(hours=1)
        end_date = now

        station = MagicMock()
        station.id = PydanticObjectId()

        user = MagicMock()
        user.id = PydanticObjectId()

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = [user]

        mock_dashboard_repo.get_building = AsyncMock(return_value=building)

        ext_data = ExtData(user_id=user.id, grid_state=True, received_at=now - timedelta(minutes=30))
        mock_ext_data_repo.get_ext_data_statistics = AsyncMock(return_value=[ext_data])
        mock_ext_data_repo.get_last_ext_data_before_date = AsyncMock(return_value=ext_data)
        mock_stations_data_repo.get_full_station_data_range = AsyncMock(return_value=[])

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_power_logs(PydanticObjectId(), start_date, end_date)
        assert result is not None
        assert len(result.periods) > 0

    @pytest.mark.asyncio
    async def test_get_power_logs_no_events(self):
        """Test get_power_logs with no events."""
        mock_events = MagicMock()
        mock_dashboard_repo = MagicMock()
        mock_ext_data_repo = MagicMock()
        mock_stations_repo = MagicMock()
        mock_stations_data_repo = MagicMock()
        mock_users_repo = MagicMock()

        now = datetime.now(timezone.utc)
        start_date = now - timedelta(hours=1)
        end_date = now

        station = MagicMock()
        station.id = PydanticObjectId()

        user = MagicMock()
        user.id = PydanticObjectId()

        building = MagicMock()
        building.id = PydanticObjectId()
        building.station = station
        building.report_users = [user]

        mock_dashboard_repo.get_building = AsyncMock(return_value=building)
        mock_ext_data_repo.get_ext_data_statistics = AsyncMock(return_value=[])
        mock_ext_data_repo.get_last_ext_data_before_date = AsyncMock(return_value=None)
        mock_stations_data_repo.get_full_station_data_range = AsyncMock(return_value=[])

        mock_settings = AsyncMock()
        mock_settings.get_number = AsyncMock(return_value=25)
        service = ReadOnlyDashboardService(mock_events, mock_dashboard_repo, mock_ext_data_repo, mock_stations_repo, mock_stations_data_repo, mock_users_repo, mock_settings)
        result = await service.get_power_logs(PydanticObjectId(), start_date, end_date)
        assert result is not None
        assert len(result.periods) == 1