/**
 * Port of `back-end/app/services/message_generator/models.py` and
 * `template_method.py`.
 *
 * In Python a template request was a frozen dataclass, which gave it value
 * hashing for free: the collector could hold requests in a `set` and the
 * resolver could use them as dict keys. Requests cross the sandbox boundary as
 * plain JSON here, so the canonical description is the explicit deduplication
 * key instead — see {@link requestKey}.
 */

/** How a bound request method behaves for the current render pass. */
export enum TemplateMethodMode {
  Collect = "Collect",
  Resolve = "Resolve",
}

/** A request the host resolves between the Collect and Resolve passes. */
export interface TemplateRequest {
  /** Method name the template calls, e.g. `get_average`. */
  readonly name: string;
  /** Canonical description; the deduplication key across the boundary. */
  describe(): string;
  /** Resolves the request against the host repositories. */
  resolve(context: RequestResolverContext): Promise<unknown>;
}

/**
 * The host services a request may resolve against.
 *
 * Narrower than the full repository set: a request type declares exactly what
 * it needs, which keeps the ported request classes readable and testable.
 */
export interface RequestResolverContext {
  stationsData: StationsDataResolver;
  stations: StationsResolver;
  extData: ExtDataResolver;
  buildings: BuildingsResolver;
  settings: SettingsResolver;
  /**
   * Deye reporter cadence, from the Processor's own configuration. The Python
   * requests read it from settings; here it is the same shared `.env` value the
   * Processor already validates at startup.
   */
  reportIntervalSeconds: number;
  /** Missed reports before a station counts as offline. */
  assumedOfflineReports: number;
}

/** Port of `IStationsDataReadRepository` plus `get_station_data_tuple`. */
export interface StationsDataResolver {
  /**
   * Average of a numeric column over the window, treating missing samples as 0
   * (`$avg: { $ifNull: ["$column", 0] }`). Returns 0 when there are no samples.
   */
  getAverageColumn(
    stationId: string,
    column: string,
    start: Date | null,
    end: Date | null,
  ): Promise<number>;
  /** Latest measurement for a station, or null when it has never reported. */
  getLastStationData(
    stationId: string,
  ): Promise<{ batterySoc: number | null } | null>;
  /** Whether the newest sample is older than the assumed-offline threshold. */
  getAssumedConnectionStatus(
    stationId: string,
    reportIntervalSeconds: number,
    assumedOfflineReports: number,
  ): Promise<"NORMAL" | "OFFLINE">;
}

/** Port of `IStationsReadRepository`. */
export interface StationsResolver {
  getStation(stationId: string): Promise<StationResolverRecord | null>;
}

/** The station fields the request types read. */
export interface StationResolverRecord {
  id: string;
  batteryCapacity: number | null;
  dischargeTargetSoc: number | null;
  chargeTargetSoc: number | null;
}

/** Port of `IExtDataReadRepository`. */
export interface ExtDataResolver {
  getLastExtDataByUserIds(
    userIds: string[],
  ): Promise<Map<string, { gridState: boolean }>>;
}

/** Port of `IDashboardReadRepository.get_building_by_station_id`. */
export interface BuildingsResolver {
  getBuildingByStationId(
    stationId: string,
  ): Promise<{ reportUserIds: string[] } | null>;
}

/** Port of `SettingsService`, narrowed to the typed getters requests use. */
export interface SettingsResolver {
  getInt(key: string, fallback: number): Promise<number>;
  getNumber(key: string, fallback: number): Promise<number>;
}

/**
 * Builds the canonical description of a request.
 *
 * Mirrors `TemplateRequest.describe()`: `name(field=value, …)`. Because this
 * string is the deduplication key, the field order is the declaration order
 * and the values are rendered the way the template passed them.
 */
export function describeRequest(
  name: string,
  fields: Record<string, unknown>,
): string {
  const rendered = Object.entries(fields)
    .map(([key, value]) => `${key}=${formatValue(value)}`)
    .join(", ");
  return `${name}(${rendered})`;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  // An invalid Date would throw from `toISOString`, which would turn a
  // description into a render failure; `String` yields "Invalid Date" instead.
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  }
  return String(value);
}

/**
 * The deduplication key for a request.
 *
 * Requests arrive as plain JSON, so identity is the canonical description
 * rather than object identity. Two calls that render the same description are
 * the same request and are resolved once.
 */
export function requestKey(request: TemplateRequest): string {
  return request.describe();
}

/**
 * A request method bound to a station and a render pass.
 *
 * Port of `TemplateMethod.bind`: the fixed kwargs are captured at bind time and
 * the template's positional arguments fill the remaining parameters, exactly as
 * the Python `zip(remaining, args)` did.
 */
export function bindRequest(
  name: string,
  paramNames: string[],
  fixed: Record<string, unknown>,
  context: TemplateRequestContext,
  mode: TemplateMethodMode,
  create: (name: string, fields: Record<string, unknown>) => TemplateRequest,
): (...args: unknown[]) => unknown {
  return (...args: unknown[]): unknown => {
    const fields: Record<string, unknown> = { ...fixed };
    const remaining = paramNames.filter((key) => !(key in fields));
    remaining.forEach((key, index) => {
      if (index < args.length) fields[key] = args[index];
    });

    const request = create(name, fields);
    return mode === TemplateMethodMode.Collect
      ? context.addRequest(request)
      : context.getResolvedValue(request);
  };
}

/**
 * Port of `TemplateRequestContext`.
 *
 * Collect mode records requests and returns the request object itself, which is
 * what the template sees on the first pass; Resolve mode returns the resolved
 * value.
 */
export class TemplateRequestContext {
  private readonly requests = new Map<string, TemplateRequest>();
  private readonly resolved = new Map<string, unknown>();
  private readonly collected: { request: string; value: unknown }[] = [];

  constructor(private readonly collectData = false) {}

  addRequest(request: TemplateRequest): TemplateRequest {
    this.requests.set(requestKey(request), request);
    return request;
  }

  /**
   * Resolves every collected request once, then records the collected data when
   * the caller asked for it.
   *
   * A request that resolves to `null` is a failure in the legacy code
   * (`get_resolved_value` raised), so it is reported the same way rather than
   * silently becoming zero.
   */
  async resolveRequests(context: RequestResolverContext): Promise<void> {
    for (const [key, request] of this.requests) {
      const value = await request.resolve(context);
      if (value === null || value === undefined) {
        throw new Error(`No resolved value for request ${request.describe()}!`);
      }
      this.resolved.set(key, value);
      if (this.collectData) {
        this.collected.push({ request: request.describe(), value });
      }
    }
  }

  getResolvedValue(request: TemplateRequest): ResolvedValue {
    const key = requestKey(request);
    if (!this.resolved.has(key)) {
      throw new Error(`No resolved value for request ${request.describe()}!`);
    }
    return new ResolvedValue(this.resolved.get(key));
  }

  get collectedData(): { request: string; value: unknown }[] {
    return this.collected;
  }
}

/**
 * Port of `ResolvedValue`.
 *
 * The legacy class wrapped a resolved value so a template could use it in
 * arithmetic and comparisons before the second pass. JavaScript values already
 * behave that way, so the wrapper only has to reproduce the `None` → `0`
 * coercion.
 */
export class ResolvedValue {
  readonly value: unknown;

  constructor(value: unknown) {
    this.value = value === null || value === undefined ? 0 : value;
  }

  valueOf(): unknown {
    return this.value;
  }

  toString(): string {
    return String(this.value);
  }
}
