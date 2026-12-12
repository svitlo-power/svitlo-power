/**
 * Python `datetime.isoformat()` shapes for legacy-parity payloads.
 *
 * The legacy back-end serializes datetimes with `isoformat()`: fractional
 * seconds (six digits) only when non-zero, no zone suffix for naive values,
 * and `+00:00` for aware UTC values. Matching that keeps proxied payloads
 * byte-identical to the legacy ones.
 */
export function formatPythonIso(value: Date, aware: boolean): string {
  const base = value.toISOString().slice(0, 19); // YYYY-MM-DDTHH:mm:ss
  const ms = value.getUTCMilliseconds();
  const fraction = ms === 0 ? "" : `.${String(ms).padStart(3, "0")}000`;
  return `${base}${fraction}${aware ? "+00:00" : ""}`;
}

/**
 * Naive-UTC `datetime.isoformat()` shape, as the legacy settings timestamps
 * serialize. Empty string when unset, matching the legacy `""` default.
 */
export function formatLegacyTimestamp(
  value: Date | string | null | undefined,
): string {
  if (value === null || value === undefined) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return formatPythonIso(date, false);
}
