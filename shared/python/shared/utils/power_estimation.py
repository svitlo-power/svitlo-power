import logging
import math
from typing import Optional

logger = logging.getLogger(__name__)

# Global settings service instance (will be set during app initialization)
_settings_service = None


def set_settings_service(service):
    """Set the settings service instance."""
    global _settings_service
    _settings_service = service


async def get_discharge_target_soc(station=None) -> int:
    """Get discharge target SOC from settings or station override."""
    if station is not None and station.discharge_target_soc is not None:
        return station.discharge_target_soc
    if _settings_service:
        return await _settings_service.get_int("discharge_target_soc", 10)
    return 10


async def get_charge_target_soc(station=None) -> int:
    """Get charge target SOC from settings or station override."""
    if station is not None and station.charge_target_soc is not None:
        return station.charge_target_soc
    if _settings_service:
        return await _settings_service.get_int("charge_target_soc", 97)
    return 97


def get_kilowatthour_consumption(average_consumption_w: float, minutes: int):
    return average_consumption_w * minutes / 60000.0


def round_watts(watts: float) -> int:
    """Round a watt value to whole watts.

    The snapshot contract publishes whole watts, and the TypeScript producer
    has to land on the same number: Python's built-in `round` is banker's
    rounding while JavaScript's `Math.round` is half-up, so both sides use
    half-up explicitly.
    """
    if watts >= 0:
        return int(math.floor(watts + 0.5))
    return -int(math.floor(-watts + 0.5))


def format_duration(seconds: int) -> str:
    """Format a duration in seconds as the contract's `HH:MM` string."""
    hours = int(seconds // 3600)
    minutes = int((seconds % 3600) // 60)
    return f"{hours:02d}:{minutes:02d}"


def _format_hours_minutes(time_left: float) -> str:
    """Legacy `HH:MM` rendering kept bit-identical to the original producer.

    Multiplying by 3600 and back can land on the other side of a float
    boundary (`9.7` becomes `34920.0`, which reads as `09:42` instead of the
    published `09:41`), so the `HH:MM` fields keep the original arithmetic.
    """
    hours = int(time_left)
    minutes = int((time_left - hours) * 60)
    return f"{hours:02d}:{minutes:02d}"


async def get_estimate_discharge_time_seconds(
    batt_capacity_kwh: float,
    batt_soc: int,
    average_consumption_kwh: float,
    target_batt_soc: Optional[int] = None,
    station=None,
) -> int:
    """Estimated seconds until the battery reaches the discharge target SOC."""
    if target_batt_soc is None:
        target_batt_soc = await get_discharge_target_soc(station)

    if average_consumption_kwh == 0:
        return 0

    remaining_energy_kwh = batt_capacity_kwh * (batt_soc - target_batt_soc) / 100
    time_left = remaining_energy_kwh / average_consumption_kwh
    return int(time_left * 3600)


async def get_estimate_charge_time_seconds(
    batt_capacity_kwh: float,
    current_batt_soc: int,
    charge_power_kw: float,
    target_batt_soc: Optional[int] = None,
    station=None,
) -> int:
    """Estimated seconds until the battery reaches the charge target SOC."""
    if target_batt_soc is None:
        target_batt_soc = await get_charge_target_soc(station)

    if charge_power_kw == 0:
        return 0

    remaining_energy_kwh = batt_capacity_kwh * (target_batt_soc - current_batt_soc) / 100
    time_left = remaining_energy_kwh / charge_power_kw
    return int(time_left * 3600)


async def get_estimate_discharge_time(
    batt_capacity_kwh: float,
    batt_soc: int,
    average_consumption_kwh: float,
    target_batt_soc: Optional[int] = None,
    station=None,
) -> str:
    """Estimated time to the discharge target SOC, formatted as `HH:MM`."""
    if target_batt_soc is None:
        target_batt_soc = await get_discharge_target_soc(station)

    if average_consumption_kwh == 0:
        return "00:00"

    remaining_energy_kwh = batt_capacity_kwh * (batt_soc - target_batt_soc) / 100
    time_left = remaining_energy_kwh / average_consumption_kwh
    return _format_hours_minutes(time_left)


async def get_estimate_charge_time(
    batt_capacity_kwh: float,
    current_batt_soc: int,
    charge_power_kw: float,
    target_batt_soc: Optional[int] = None,
    station=None,
) -> str:
    """Estimated time to the charge target SOC, formatted as `HH:MM`."""
    if target_batt_soc is None:
        target_batt_soc = await get_charge_target_soc(station)

    if charge_power_kw == 0:
        return "00:00"

    remaining_energy_kwh = batt_capacity_kwh * (target_batt_soc - current_batt_soc) / 100
    time_left = remaining_energy_kwh / charge_power_kw
    return _format_hours_minutes(time_left)