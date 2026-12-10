import type { SchedulesResponse } from "../domain.js";
import {
  parseSchedulesResponse,
  YasnoValidationError,
  type YasnoProvider,
  type YasnoRegion,
} from "./models.js";

/**
 * Framework-agnostic Yasno outage-schedule client, ported from
 * `shared/python/shared/services/outages_schedule/service.py`.
 *
 * The Python service couples the HTTP fetch, the region cache and the Redis
 * write in one class. Here the fetch and normalisation live in this client;
 * the caller owns persistence (the Redis `outages_schedule` hash) and the
 * `outages_updated` broadcast, so the Processing job can write through its
 * own repository exactly as the snapshot builder does.
 *
 * `fetchJson` is injectable so unit tests never touch the network; the
 * default implementation mirrors `_fetch_yasno_json`: the Yasno headers, a
 * 10s timeout, and `raise_for_status` semantics.
 */

export const YASNO_API =
  "https://app.yasno.ua/api/blackout-service/public/shutdowns";
export const YASNO_REGIONS_API =
  "https://app.yasno.ua/api/blackout-service/public/shutdowns/addresses/v2/regions";

export const YASNO_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)",
  Accept: "application/json",
};

export const YASNO_TIMEOUT_MS = 10_000;
export const REGIONS_CACHE_TTL_MS = 300_000;

/** Fetches one Yasno JSON document; throws on a non-2xx response. */
export type YasnoFetchJson = (url: string) => Promise<unknown>;

export async function fetchYasnoJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: YASNO_HEADERS,
    signal: AbortSignal.timeout(YASNO_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`YASNO request failed: HTTP ${response.status}`);
  }
  return response.json();
}

export interface YasnoClientOptions {
  fetchJson?: YasnoFetchJson;
  /** Clock for the region cache; injectable for tests. */
  now?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * First truthy value, mirroring Python's `or` chain: an empty string or a
 * `0` id falls through to the next key, exactly as `item.get("value") or
 * item.get("name")` does in `fetch_regions`.
 */
function firstTruthy(...values: unknown[]): unknown {
  for (const value of values) {
    if (value) return value;
  }
  return undefined;
}

/**
 * Normalises one raw provider entry, mirroring the list comprehension in
 * `fetch_regions`: entries without a usable id or name are dropped.
 */
function normaliseProvider(value: unknown): YasnoProvider | null {
  if (!isRecord(value)) return null;
  const id = firstTruthy(value.id, value.dsoId);
  const name = firstTruthy(value.name, value.value);
  if (id === undefined || name === undefined) {
    return null;
  }
  return { id: Number(id), name: String(name) };
}

/**
 * Normalises the regions payload, mirroring `fetch_regions`: accepts a bare
 * list or a `{ regions }` / `{ items }` envelope, and drops entries without a
 * name or id.
 */
export function normaliseRegions(data: unknown): YasnoRegion[] {
  let list: unknown = data;
  if (isRecord(data)) {
    list = data.regions ?? data.items ?? [];
  }
  if (!Array.isArray(list)) {
    throw new YasnoValidationError("Unexpected regions response from YASNO");
  }

  const regions: YasnoRegion[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const name = firstTruthy(item.value, item.name, item.regionName);
    const regionId = firstTruthy(item.id, item.regionId);
    if (name === undefined || regionId === undefined) {
      continue;
    }
    const providers = firstTruthy(item.dsos, item.providers) ?? [];
    regions.push({
      id: Number(regionId),
      value: String(name),
      label: String(name),
      dsos: (Array.isArray(providers) ? providers : [])
        .map(normaliseProvider)
        .filter((provider): provider is YasnoProvider => provider !== null),
    });
  }
  return regions;
}

/**
 * Normalises the planned-outages payload into the `SchedulesResponse` shape,
 * mirroring `OutagesScheduleService.update`: each queue contributes its
 * `today` then `tomorrow` day (when present) plus `updatedOn`, and days more
 * than two days from today are marked `WaitingForSchedule`.
 */
export function normaliseSchedule(
  data: Record<string, unknown>,
  now: Date = new Date(),
): SchedulesResponse {
  const transformed: Record<string, unknown> = {};
  for (const [queue, unitData] of Object.entries(data)) {
    if (!isRecord(unitData)) {
      throw new YasnoValidationError(
        `Unexpected schedule entry for queue ${queue}`,
      );
    }
    const days: unknown[] = [];
    if ("today" in unitData) days.push(unitData.today);
    if ("tomorrow" in unitData) days.push(unitData.tomorrow);
    transformed[queue] = { days, updatedOn: unitData.updatedOn };
  }

  const parsed = parseSchedulesResponse(transformed);
  const todayUtc = utcDay(now);
  for (const unit of Object.values(parsed)) {
    for (const day of unit.days) {
      const dayUtc = utcDay(new Date(day.date));
      if (Math.abs(dayUtc - todayUtc) > 2 * 86_400_000) {
        day.status = "WaitingForSchedule";
      }
    }
  }
  return parsed;
}

/** Milliseconds of the UTC calendar day containing `date`. */
function utcDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export class YasnoClient {
  private readonly fetchJson: YasnoFetchJson;
  private readonly now: () => number;
  private regions: YasnoRegion[] | null = null;
  private regionsFetchedAt: number | null = null;
  private regionsPromise: Promise<YasnoRegion[]> | null = null;

  constructor(options: YasnoClientOptions = {}) {
    this.fetchJson = options.fetchJson ?? fetchYasnoJson;
    this.now = options.now ?? (() => Date.now());
  }

  /** Fetches and caches regions and their providers from Yasno. */
  async fetchRegions(): Promise<YasnoRegion[]> {
    const data = await this.fetchJson(YASNO_REGIONS_API);
    const regions = normaliseRegions(data);
    this.regions = regions;
    this.regionsFetchedAt = this.now();
    return regions;
  }

  /**
   * Regions from the cache when fresh, fetching (single-flight) otherwise.
   *
   * The outage-schedule fetch resolves region/DSO from settings on every
   * 5-minute tick; once the settings hold numeric ids the region list only
   * validates them, so re-fetching it every tick is wasted work. This is the
   * cached path the tick uses; {@link fetchRegions} stays the forced refresh.
   */
  async getRegions(): Promise<YasnoRegion[]> {
    if (
      this.regions !== null &&
      this.regionsFetchedAt !== null &&
      this.now() - this.regionsFetchedAt <= REGIONS_CACHE_TTL_MS
    ) {
      return this.regions;
    }
    this.regionsPromise ??= this.fetchRegions().finally(() => {
      this.regionsPromise = null;
    });
    return this.regionsPromise;
  }

  /**
   * Providers for a region from the recent region list.
   *
   * Throws when the cache is cold or expired, mirroring
   * `get_providers_for_region`; callers that want the fetch use
   * {@link fetchProvidersForRegion}.
   */
  getProvidersForRegion(regionName: string): YasnoProvider[] {
    if (
      this.regions === null ||
      this.regionsFetchedAt === null ||
      this.now() - this.regionsFetchedAt > REGIONS_CACHE_TTL_MS
    ) {
      throw new Error("Regions have not been fetched");
    }
    const region = this.regions.find((item) => item.value === regionName);
    if (region === undefined) {
      throw new Error(`Unknown YASNO region: ${regionName}`);
    }
    return region.dsos;
  }

  /** Providers for a region, fetching the region list when the cache is stale. */
  async fetchProvidersForRegion(regionName: string): Promise<YasnoProvider[]> {
    await this.getRegions();
    return this.getProvidersForRegion(regionName);
  }

  /** Available queue names for a region and provider. */
  async fetchQueues(regionId: number, dsoId: number): Promise<string[]> {
    const url = `${YASNO_API}/regions/${regionId}/dsos/${dsoId}/planned-outages`;
    const data = await this.fetchJson(url);
    if (isRecord(data)) {
      return Object.keys(data);
    }
    if (Array.isArray(data)) {
      const queues: string[] = [];
      for (const item of data) {
        if (!isRecord(item)) continue;
        const name = item.name ?? item.value;
        if (name) queues.push(String(name));
      }
      return queues;
    }
    throw new YasnoValidationError("Unexpected queues response from YASNO");
  }

  /**
   * Fetches and normalises the planned-outage schedule for one region/DSO.
   *
   * Mirrors `OutagesScheduleService.update` minus the persistence and the
   * broadcast, which the caller owns.
   */
  async fetchSchedule(
    region: number,
    dso: number,
    now: Date = new Date(),
  ): Promise<SchedulesResponse> {
    const url = `${YASNO_API}/regions/${region}/dsos/${dso}/planned-outages`;
    const data = await this.fetchJson(url);
    if (!isRecord(data)) {
      throw new YasnoValidationError("Unexpected schedule response from YASNO");
    }
    return normaliseSchedule(data, now);
  }
}
