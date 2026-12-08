/**
 * Deye API response types, mirroring the Python Pydantic models in
 * `back-end/app/models/deye.py`.
 *
 * The Deye API returns camelCase keys (for example `batteryPower`,
 * `batterySOC`, `lastUpdateTime`), so these interfaces use the wire names
 * directly rather than snake_case aliases.
 */

export interface DeyeStation {
  id: number;
  name: string;
  ownerName?: string | null;
  batterySOC?: number | null;
  connectionStatus?:
    "NORMAL" | "NO_DEVICE" | "ALL_OFFLINE" | "PARTIAL_OFFLINE" | null;
  contactPhone?: string | null;
  createdDate?: number | null;
  generationPower?: number | null;
  gridInterconnectionType?: string | null;
  installedCapacity?: number | null;
  lastUpdateTime?: number | null;
  locationAddress?: string | null;
  locationLat?: number | null;
  locationLng?: number | null;
  regionNationId?: number | null;
  regionTimezone?: string | null;
  startOperatingTime?: number | null;
}

export interface DeyeStationList {
  code: string;
  msg: string;
  requestId: string;
  stationList: DeyeStation[];
  success: boolean;
  total: number;
}

export interface DeyeStationData {
  batteryPower?: number | null;
  batterySOC?: number | null;
  chargePower?: number | null;
  code: string;
  consumptionPower?: number | null;
  dischargePower?: number | null;
  generationPower?: number | null;
  gridPower?: number | null;
  irradiateIntensity?: number | null;
  lastUpdateTime: number;
  msg: string;
  purchasePower?: number | null;
  requestId: string;
  success: boolean;
  wirePower?: number | null;
}
