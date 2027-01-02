import type { ClientConfig } from "../clients/client-config.js";
import type { StoredState } from "../state/state-store.service.js";

export const GRID_POWER_THRESHOLD = 0.1;

const GRID_POWER_FIELDS = [
  "gridPower",
  "grid_power",
  "purchasePower",
  "purchase_power",
  "wirePower",
  "wire_power",
];

/** Rounds to 3 decimals, returns null for null/undefined/unparseable. */
export function normalizeNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.round((parsed + Number.EPSILON) * 1000) / 1000;
}

/** First present (not null/undefined) alias value, else null. */
export function getFieldValue(
  payload: Record<string, unknown>,
  fieldNames: string[],
): unknown {
  for (const field of fieldNames) {
    const value = payload[field];
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Pure transformer ported from `app/transformers.py`.
 *
 * `status` mirrors Python's `raw.get("success", True)`: a missing `success`
 * key is treated as success; only an explicit false marks an error.
 */
export function normalizeStationData(
  client: ClientConfig,
  raw: unknown,
): StoredState {
  const root = asRecord(raw);
  const payload = ("data" in root ? root.data : root) as unknown;
  const data = asRecord(payload);

  const gridPower = normalizeNumber(getFieldValue(data, GRID_POWER_FIELDS));
  const gridState =
    gridPower === null ? null : Math.abs(gridPower) > GRID_POWER_THRESHOLD;

  return {
    client_id: client.clientId,
    station_id: client.stationId,
    received_at: new Date().toISOString(),
    status: root.success === false ? "error" : "ok",
    message: root.msg === undefined ? null : (root.msg as string | null),
    grid_state: gridState,
    grid_power: gridPower,
    generation_power: normalizeNumber(
      getFieldValue(data, ["generationPower", "generation_power"]),
    ),
    consumption_power: normalizeNumber(
      getFieldValue(data, ["consumptionPower", "consumption_power"]),
    ),
    battery_soc: normalizeNumber(
      getFieldValue(data, ["batterySOC", "battery_soc"]),
    ),
    battery_power: normalizeNumber(
      getFieldValue(data, ["batteryPower", "battery_power"]),
    ),
    charge_power: normalizeNumber(
      getFieldValue(data, ["chargePower", "charge_power"]),
    ),
    discharge_power: normalizeNumber(
      getFieldValue(data, ["dischargePower", "discharge_power"]),
    ),
    purchase_power: normalizeNumber(
      getFieldValue(data, ["purchasePower", "purchase_power"]),
    ),
    wire_power: normalizeNumber(
      getFieldValue(data, ["wirePower", "wire_power"]),
    ),
    irradiate_intensity: normalizeNumber(
      getFieldValue(data, ["irradiateIntensity", "irradiate_intensity"]),
    ),
    last_update_time: normalizeNumber(
      getFieldValue(data, ["lastUpdateTime", "last_update_time"]),
    ),
  };
}

/**
 * Change detection: no previous state always counts as changed (first
 * observation posts); otherwise compares the derived `grid_state`.
 */
export function isGridStateChanged(
  prev: Partial<StoredState> | null | undefined,
  curr: Partial<StoredState>,
): boolean {
  if (!prev) return true;
  return (prev.grid_state ?? null) !== (curr.grid_state ?? null);
}
