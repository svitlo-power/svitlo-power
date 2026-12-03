import { getEstimateDischargeTime } from "@svitlo-power/shared-typescript";
import {
  describeRequest,
  type RequestResolverContext,
  type TemplateRequest,
} from "./context.js";

/**
 * Port of `back-end/app/services/message_generator/requests/`.
 *
 * Each class mirrors its Python counterpart: the same `name` the template calls,
 * the same fields in the same order (so the canonical description matches), and
 * the same resolution against the host repositories.
 *
 * `NumericTemplateRequest` is ported as {@link NumericTemplateRequest}: in
 * Python it gave an *unresolved* request numeric behaviour (`__add__`,
 * `__gt__`, `__str__` → `"0"`, …) so a template could use the value before the
 * Resolve pass substituted the real one. Without it a Collect-pass value
 * crossed as the raw request object and a template saw
 * `{"value":493.84…}` where Python produced `0`.
 */

/**
 * Port of `NumericTemplateRequest`.
 *
 * In Python this base class gave an *unresolved* request numeric behaviour
 * (`__add__`, `__gt__`, `__str__` → `"0"`, …), so a template that read a value
 * during the Collect pass saw `0` rather than the request object. The marker
 * {@link isTemplateRequest} is what lets the sandbox boundary reproduce that:
 * a request crossing before it is resolved becomes `0`.
 */
export class NumericTemplateRequest implements TemplateRequest {
  readonly name: string = "";

  describe(): string {
    return "";
  }

  resolve(context: RequestResolverContext): Promise<unknown> {
    void context;
    return Promise.resolve(0);
  }

  /** The Collect-pass value behaves as `0`, matching the Python dunders. */
  valueOf(): number {
    return 0;
  }

  toString(): string {
    return "0";
  }
}

/**
 * Whether a value is an unresolved template request.
 *
 * Every request class extends {@link NumericTemplateRequest}, so the marker is
 * inherited and a new request type is covered without touching the boundary.
 */
export function isTemplateRequest(
  value: unknown,
): value is NumericTemplateRequest {
  return value instanceof NumericTemplateRequest;
}

/** Port of `AverageRequest`. */
export class AverageRequest
  extends NumericTemplateRequest
  implements TemplateRequest
{
  override readonly name = "get_average";

  constructor(
    readonly stationId: string,
    readonly column: string,
    readonly startDate: Date,
  ) {
    super();
  }

  describe(): string {
    return describeRequest(this.name, {
      station_id: this.stationId,
      column: this.column,
      start_date: this.startDate,
    });
  }

  resolve(context: RequestResolverContext): Promise<number> {
    return context.stationsData.getAverageColumn(
      this.stationId,
      this.column,
      this.startDate,
      new Date(),
    );
  }
}

/** Port of `AverageAllRequest`. */
export class AverageAllRequest
  extends NumericTemplateRequest
  implements TemplateRequest
{
  override readonly name = "get_average_all";

  constructor(
    readonly stationId: string,
    readonly column: string,
    readonly startDate: Date | null = null,
  ) {
    super();
  }

  describe(): string {
    return describeRequest(this.name, {
      station_id: this.stationId,
      column: this.column,
      start_date: this.startDate,
    });
  }

  resolve(context: RequestResolverContext): Promise<number> {
    return context.stationsData.getAverageColumn(
      this.stationId,
      this.column,
      this.startDate,
      new Date(),
    );
  }
}

/** Port of `AverageMinutesRequest`. */
export class AverageMinutesRequest
  extends NumericTemplateRequest
  implements TemplateRequest
{
  override readonly name = "get_average_minutes";

  constructor(
    readonly stationId: string,
    readonly column: string,
    readonly minutes: number,
  ) {
    super();
  }

  describe(): string {
    return describeRequest(this.name, {
      station_id: this.stationId,
      column: this.column,
      minutes: this.minutes,
    });
  }

  resolve(context: RequestResolverContext): Promise<number> {
    const now = new Date();
    return context.stationsData.getAverageColumn(
      this.stationId,
      this.column,
      new Date(now.getTime() - this.minutes * 60_000),
      now,
    );
  }
}

/** Port of `AssumedStateRequest`. */
export class AssumedStateRequest
  extends NumericTemplateRequest
  implements TemplateRequest
{
  override readonly name = "get_assumed_state";

  constructor(readonly stationId: string) {
    super();
  }

  describe(): string {
    return describeRequest(this.name, { station_id: this.stationId });
  }

  resolve(context: RequestResolverContext): Promise<string> {
    return context.stationsData.getAssumedConnectionStatus(
      this.stationId,
      context.reportIntervalSeconds,
      context.assumedOfflineReports,
    );
  }

  /** `AssumedStationStatus.NORMAL` — the legacy `__str__`. */
  toString(): string {
    return "NORMAL";
  }
}

/** Port of `EstimateDischargeTimeRequest`. */
export class EstimateDischargeTimeRequest
  extends NumericTemplateRequest
  implements TemplateRequest
{
  override readonly name = "get_estimate_discharge_time";

  /**
   * Station **document** id (`StationData.station_id`), not the external Deye
   * `station_id`. The asymmetry is load-bearing and preserved from the Python
   * comment on the same field.
   */
  constructor(readonly stationId: string) {
    super();
  }

  describe(): string {
    return describeRequest(this.name, { station_id: this.stationId });
  }

  async resolve(context: RequestResolverContext): Promise<string> {
    const station = await context.stations.getStation(this.stationId);
    if (station === null || station.batteryCapacity === null) return "00:00";

    const stationData = await context.stationsData.getLastStationData(
      station.id,
    );
    if (stationData === null || stationData.batterySoc === null) return "00:00";

    const minutes = await context.settings.getInt(
      "estimate_discharge_period_minutes",
      25,
    );
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - minutes * 60_000);

    const averageConsumptionW =
      (await context.stationsData.getAverageColumn(
        station.id,
        "consumption_power",
        startDate,
        endDate,
      )) || 0;

    return getEstimateDischargeTime(
      station.batteryCapacity,
      stationData.batterySoc,
      averageConsumptionW / 1000.0,
      undefined,
      // `PowerEstimationStation` uses snake_case; the resolver record is
      // camelCase, so the two SOC overrides are mapped explicitly.
      {
        discharge_target_soc: station.dischargeTargetSoc,
        charge_target_soc: station.chargeTargetSoc,
      },
      context.settings,
    );
  }

  /** `"00:00"` — the legacy `__str__`. */
  toString(): string {
    return "00:00";
  }
}

/** Port of `GetExtGridStateRequest`. */
export class GetExtGridStateRequest implements TemplateRequest {
  readonly name = "get_ext_grid_state";

  constructor(readonly stationId: string) {}

  describe(): string {
    return describeRequest(this.name, { station_id: this.stationId });
  }

  async resolve(context: RequestResolverContext): Promise<boolean> {
    // The Python code looked the building up by the station document id, which
    // is what `Building.station` references.
    const building = await context.buildings.getBuildingByStationId(
      this.stationId,
    );
    if (building === null) return false;

    const states = await context.extData.getLastExtDataByUserIds(
      building.reportUserIds,
    );
    for (const state of states.values()) {
      if (state.gridState) return true;
    }
    return false;
  }
}

/**
 * Parameter names of each request type, in declaration order.
 *
 * `bindRequest` uses this to map the template's positional arguments onto the
 * fields the Python `inspect.signature` derived at bind time.
 */
export const REQUEST_PARAM_NAMES: Record<string, string[]> = {
  get_average: ["station_id", "column", "start_date"],
  get_average_all: ["station_id", "column", "start_date"],
  get_average_minutes: ["station_id", "column", "minutes"],
  get_assumed_state: ["station_id"],
  get_estimate_discharge_time: ["station_id"],
  get_ext_grid_state: ["station_id"],
};

/** Builds a request from the fields a bound method collected. */
export function createRequest(
  name: string,
  fields: Record<string, unknown>,
): TemplateRequest {
  const stationId = String(fields.station_id ?? "");
  switch (name) {
    case "get_average":
      return new AverageRequest(
        stationId,
        String(fields.column ?? ""),
        toDate(fields.start_date),
      );
    case "get_average_all":
      return new AverageAllRequest(
        stationId,
        String(fields.column ?? ""),
        fields.start_date === null || fields.start_date === undefined
          ? null
          : toDate(fields.start_date),
      );
    case "get_average_minutes":
      return new AverageMinutesRequest(
        stationId,
        String(fields.column ?? ""),
        Number(fields.minutes ?? 0),
      );
    case "get_assumed_state":
      return new AssumedStateRequest(stationId);
    case "get_estimate_discharge_time":
      return new EstimateDischargeTimeRequest(stationId);
    case "get_ext_grid_state":
      return new GetExtGridStateRequest(stationId);
    default:
      throw new Error(`Unknown template request '${name}'`);
  }
}

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}
