/**
 * Timezone helpers for message templates.
 *
 * The Python generator rendered `now`, `last_sent_time` and each measurement's
 * `last_update_time` in the message timezone (`BOT_TIMEZONE`), via
 * `datetime.astimezone(self._message_timezone)` and `StationData.to_dict(tz)`.
 * A migrated template that formats one of those values therefore expects local
 * time, not UTC. These helpers reproduce that without a date library: the
 * offset is derived from `Intl.DateTimeFormat`, which is built into Node.
 */

/**
 * Formats `value` as an ISO-8601 string in `timeZone`, including the numeric
 * offset (e.g. `2026-01-01T14:00:00.000+02:00`).
 *
 * Returns `null` for a null input so a missing `last_sent_time` stays missing,
 * matching the Python `None`.
 */
export function formatInTimeZone(
  value: Date | null,
  timeZone: string,
): string | null {
  if (value === null) return null;
  return toIsoInTimeZone(value, timeZone);
}

/**
 * ISO-8601 rendering of `value` in `timeZone` with a numeric offset.
 *
 * An unknown timezone falls back to UTC rather than throwing, matching
 * `MessageGeneratorService._try_get_timezone` on the Python side.
 */
export function toIsoInTimeZone(value: Date, timeZone: string): string {
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(value);

  const lookup: Record<string, string> = {};
  for (const part of parts) lookup[part.type] = part.value;

  // `hour` can render as "24" at midnight in some runtimes; normalise to "00".
  const hour = lookup.hour === "24" ? "00" : lookup.hour;
  const milliseconds = String(value.getMilliseconds()).padStart(3, "0");
  const offset = offsetFor(value, zone);

  return (
    `${lookup.year}-${lookup.month}-${lookup.day}` +
    `T${hour}:${lookup.minute}:${lookup.second}.${milliseconds}${offset}`
  );
}

/**
 * The `±HH:MM` offset `timeZone` had at `value`.
 *
 * Derived by comparing the wall-clock reading in the zone against the UTC
 * reading, so it accounts for daylight saving at the given instant.
 */
function offsetFor(value: Date, timeZone: string): string {
  const offsetMinutes = computeOffsetMinutes(value, timeZone);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return `${sign}${hours}:${minutes}`;
}

function computeOffsetMinutes(value: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(value);

  const lookup: Record<string, string> = {};
  for (const part of parts) lookup[part.type] = part.value;

  const hour = lookup.hour === "24" ? "00" : lookup.hour;
  const asUtc = Date.UTC(
    Number(lookup.year),
    Number(lookup.month) - 1,
    Number(lookup.day),
    Number(hour),
    Number(lookup.minute),
    Number(lookup.second),
  );

  // `value` truncated to whole seconds, so the difference is a whole minute
  // count unaffected by milliseconds.
  const utcSeconds = Math.floor(value.getTime() / 1000) * 1000;
  return Math.round((asUtc - utcSeconds) / 60_000);
}

function isValidTimeZone(timeZone: string): boolean {
  if (timeZone === "UTC") return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
    return true;
  } catch {
    return false;
  }
}
