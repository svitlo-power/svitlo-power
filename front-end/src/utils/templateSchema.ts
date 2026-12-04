/**
 * Template-facing shape of a message, shared by the editor's autocomplete and
 * the actuality check.
 *
 * The keys mirror what the Processing service hands a template:
 *
 * - `station` / `data.station` / `data.stations[]` are the *station entries* —
 *   the legacy `StationData.to_dict()` measurement pair plus the station's own
 *   fields, and (for `current` / `previous`) the sixteen snake_case
 *   measurement keys.
 * - The six request methods are bound onto each entry by the generator, but
 *   only when the newest measurement carries a `station_id`.
 *
 * Keeping this in one place is deliberate: the Processor's mapper, the
 * front-end autocomplete and the actuality check must agree on the same key
 * set, or the editor will suggest fields the renderer never provides.
 */

/** Measurement keys, exactly as `StationData.to_dict()` emitted them. */
export const MEASUREMENT_KEYS = [
  "id",
  "station_id",
  "battery_power",
  "battery_soc",
  "charge_power",
  "code",
  "consumption_power",
  "discharge_power",
  "generation_power",
  "grid_power",
  "irradiate_intensity",
  "last_update_time",
  "msg",
  "purchase_power",
  "request_id",
  "wire_power",
] as const;

/** Station entry fields that come from the station, not the measurement. */
export const STATION_FIELDS = [
  "name",
  "grid_interconnection_type",
  "connection_status",
  "battery_capacity",
] as const;

/**
 * Request methods bound onto a station entry, with their parameter names in
 * declaration order.
 *
 * The arity is what the actuality check validates against: the generator binds
 * the Deye `station_id` (and `start_date` for `get_average`) as fixed
 * arguments, so the template supplies only the remaining ones.
 */
export const REQUEST_METHODS: Record<string, string[]> = {
  get_average: ["column"],
  get_average_all: ["column"],
  get_average_minutes: ["column", "minutes"],
  get_assumed_state: [],
  get_estimate_discharge_time: [],
  get_ext_grid_state: [],
};

/** Top-level template data keys. */
export const DATA_KEYS = [
  "stations",
  "station",
  "now",
  "last_sent_time",
  "timeout",
] as const;

/**
 * Members reachable from a station entry.
 *
 * A station entry is the *merged* dict the generator builds: the
 * `{previous, current}` measurement pair, the station's own fields, and the six
 * request methods bound onto it. The measurement keys are **not** direct
 * members — a template reads `station.current.battery_soc`, not
 * `station.battery_soc`.
 */
export const STATION_MEMBERS: string[] = [
  "current",
  "previous",
  ...STATION_FIELDS,
  ...Object.keys(REQUEST_METHODS),
];

/**
 * Members reachable from the `current` / `previous` measurement objects.
 *
 * These are the legacy `StationData.to_dict()` keys, verbatim.
 */
export const MEASUREMENT_MEMBERS: string[] = [...MEASUREMENT_KEYS];

/** Members reachable from the `data` object. */
export const TEMPLATE_DATA_MEMBERS: string[] = [...DATA_KEYS];

/**
 * Fields whose absence from a live measurement is worth flagging.
 *
 * `id` and `station_id` are the two the request binding depends on, so a
 * measurement missing either one silently loses its methods.
 */
export const REQUIRED_MEASUREMENT_KEYS: string[] = ["id", "station_id"];
