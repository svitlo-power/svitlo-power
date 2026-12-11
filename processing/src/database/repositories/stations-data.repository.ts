import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isObjectId } from "@svitlo-power/shared-typescript";
import {
  ExtDataDocument,
  StationDataDocument,
  StationDataSchemaClass,
  StationDocument,
} from "@svitlo-power/shared-typescript/schemas";
import { Model, Types } from "mongoose";
import { toIsoInTimeZone } from "../../utils/messageTime.js";

/**
 * A measurement as the template sees it.
 *
 * The keys are the legacy `StationData.to_dict()` keys, **snake_case and
 * verbatim**: a template reads `station.current.battery_soc`, so renaming
 * them to camelCase would silently break every existing message. The
 * camelCase aliases some callers use internally are added by
 * {@link toStationDataRecord} consumers, not here.
 */
export interface StationDataRecord {
  /** `stations._id` this measurement belongs to. */
  id: string | null;
  /** `stations._id` — the key `_add_methods` reads to bind requests. */
  station_id: string | null;
  battery_power: number | null;
  battery_soc: number | null;
  charge_power: number | null;
  code: string | null;
  consumption_power: number | null;
  discharge_power: number | null;
  generation_power: number | null;
  grid_power: number | null;
  irradiate_intensity: number | null;
  /**
   * Rendered in the message timezone as an ISO-8601 string with offset, as the
   * Python `to_dict(tz)` emitted a timezone-aware `datetime`.
   */
  last_update_time: string | null;
  msg: string | null;
  purchase_power: number | null;
  request_id: string | null;
  wire_power: number | null;
}

/** Camel-case view of a measurement for internal callers. */
export interface StationDataSummary {
  batterySoc: number | null;
  chargePower: number | null;
  dischargePower: number | null;
  generationPower: number | null;
  wirePower: number | null;
  consumptionPower: number | null;
  lastUpdateTime: Date | null;
}

/** Full camel-case measurement record for the station-details admin route. */
export interface StationDataFullRecord {
  id: string | null;
  stationId: string | null;
  batteryPower: number | null;
  batterySoc: number | null;
  chargePower: number | null;
  code: string | null;
  consumptionPower: number | null;
  dischargePower: number | null;
  generationPower: number | null;
  gridPower: number | null;
  irradiateIntensity: number | null;
  lastUpdateTime: Date | null;
  msg: string | null;
  purchasePower: number | null;
  requestId: string | null;
  wirePower: number | null;
}

export interface ExtDataRecord {
  gridState: boolean;
  receivedAt: Date;
}

/**
 * Read-only access to station measurements and reporter observations.
 *
 * Mirrors `StationsDataReadRepository` and `ExtDataReadRepository` from
 * `shared/python`, including the `$ifNull`-based average that treats missing
 * samples as zero.
 */
@Injectable()
export class StationsDataRepository {
  constructor(
    @InjectModel("StationData")
    private readonly stationDataModel: Model<StationDataDocument>,
    @InjectModel("ExtData")
    private readonly extDataModel: Model<ExtDataDocument>,
    @InjectModel("Station")
    private readonly stationModel: Model<StationDocument>,
  ) {}

  /**
   * Latest measurement for a station, or null when it has never reported.
   *
   * Returns the summary view: internal callers read the camel-case fields, and
   * only {@link getStationDataTuple} needs the legacy template shape.
   */
  async getLastStationData(
    stationId: string,
  ): Promise<StationDataSummary | null> {
    const document = await this.stationDataModel
      .findOne({ station_id: toObjectId(stationId) })
      .sort({ last_update_time: -1 })
      .lean<StationDataSchemaClass>()
      .exec();
    return document ? toStationDataSummary(document) : null;
  }

  /**
   * Average of a numeric column over the window, treating missing values as 0
   * (`$avg: { $ifNull: ["$column", 0] }`). Returns 0 when there are no samples.
   */
  async getAverageColumn(
    stationId: string,
    column:
      | "consumption_power"
      | "charge_power"
      | "discharge_power"
      | "generation_power"
      | "grid_power"
      | "wire_power",
    start: Date | null,
    end: Date | null,
  ): Promise<number> {
    const match: Record<string, unknown> = {
      station_id: toObjectId(stationId),
    };
    if (start || end) {
      const range: Record<string, Date> = {};
      if (start) range.$gte = start;
      if (end) range.$lte = end;
      if (Object.keys(range).length > 0) match.last_update_time = range;
    }

    const [result] = await this.stationDataModel
      .aggregate<{ avgValue: number | null }>([
        { $match: match },
        {
          $group: {
            _id: null,
            avgValue: { $avg: { $ifNull: [`$${column}`, 0] } },
          },
        },
      ])
      .exec();

    if (!result || result.avgValue === null || result.avgValue === undefined) {
      return 0;
    }
    return Number(result.avgValue);
  }

  /**
   * Loads the previous/current measurement pair for a station.
   *
   * Mirrors `StationsDataRepository.get_station_data_tuple`: the station is
   * looked up by its external Deye `station_id`, then its two newest
   * measurements are returned as `{ previous, current }` with each
   * `last_update_time` rendered in `timeZone`, as the Python `to_dict(tz)` did.
   * Returns null when the station or its measurements are missing.
   */
  async getStationDataTuple(
    stationId: number,
    timeZone: string,
  ): Promise<Record<string, unknown> | null> {
    const station = await this.stationModel.findOne({ station_id: stationId });
    if (station === null) return null;

    const documents = await this.stationDataModel
      .find({ station_id: station._id })
      .sort({ last_update_time: -1 })
      .limit(2)
      .lean<(StationDataSchemaClass & { _id?: unknown })[]>()
      .exec();
    if (documents.length === 0) return null;

    const [current, previous] = documents;
    return {
      previous: previous ? toStationDataRecord(previous, timeZone) : null,
      current: toStationDataRecord(current, timeZone),
    };
  }

  /**
   * Latest observation per reporter user. Users without observations are
   * omitted, matching the Python `first_or_none` per-user lookups.
   */
  async getLastExtDataByUserIds(
    userIds: string[],
  ): Promise<Map<string, ExtDataRecord>> {
    const unique = [...new Set(userIds.filter((id) => isObjectId(id)))];
    if (unique.length === 0) return new Map();

    const documents = await this.extDataModel
      .aggregate<
        Record<string, unknown> & {
          _id: Types.ObjectId;
          gridState: boolean;
          receivedAt: Date;
        }
      >([
        {
          $match: {
            user_id: { $in: unique.map((id) => new Types.ObjectId(id)) },
          },
        },
        { $sort: { received_at: -1 } },
        {
          $group: {
            _id: "$user_id",
            gridState: { $first: "$grid_state" },
            receivedAt: { $first: "$received_at" },
          },
        },
      ])
      .exec();

    return new Map(
      documents.map((document) => [
        String(document._id),
        { gridState: document.gridState, receivedAt: document.receivedAt },
      ]),
    );
  }

  /**
   * Whether a station should be treated as offline because its newest sample is
   * older than `reportIntervalSeconds * assumedOfflineReports`.
   */
  async getAssumedConnectionStatus(
    stationId: string,
    reportIntervalSeconds: number,
    assumedOfflineReports: number,
  ): Promise<"NORMAL" | "OFFLINE"> {
    const latest = await this.stationDataModel
      .findOne({ station_id: toObjectId(stationId) })
      .sort({ last_update_time: -1 })
      .lean<StationDataSchemaClass>()
      .exec();
    if (!latest || !latest.last_update_time) return "OFFLINE";

    const lastUpdate = new Date(latest.last_update_time).getTime();
    const elapsedSeconds = (Date.now() - lastUpdate) / 1000;
    const threshold = reportIntervalSeconds * assumedOfflineReports;
    return elapsedSeconds > threshold ? "OFFLINE" : "NORMAL";
  }

  /** Removes measurements older than `keepDays`, as `delete_old_data` does. */
  async deleteOldData(keepDays: number): Promise<void> {
    const timeout = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000);
    await this.stationDataModel.deleteMany({
      last_update_time: { $lt: timeout },
    });
  }

  /**
   * Upserts one measurement on the pair (station._id, last_update_time),
   * mirroring the legacy `add_station_data` upsert.
   *
   * `station_data` is a timeseries collection, which does not support upsert
   * operations, so this uses check-then-act: read first, then insert only when
   * no document exists for the (station_id, last_update_time) pair.
   */
  async addStationData(
    stationId: string,
    data: {
      batteryPower?: number | null;
      batterySoc?: number | null;
      chargePower?: number | null;
      code?: string | null;
      consumptionPower?: number | null;
      dischargePower?: number | null;
      generationPower?: number | null;
      gridPower?: number | null;
      irradiateIntensity?: number | null;
      lastUpdateTime: Date;
      msg?: string | null;
      purchasePower?: number | null;
      requestId?: string | null;
      wirePower?: number | null;
    },
  ): Promise<void> {
    const existing = await this.stationDataModel
      .findOne({
        station_id: toObjectId(stationId),
        last_update_time: data.lastUpdateTime,
      })
      .lean<StationDataSchemaClass>()
      .exec();
    if (existing) return;

    await this.stationDataModel.create({
      station_id: toObjectId(stationId),
      battery_power: data.batteryPower ?? null,
      battery_soc: data.batterySoc ?? null,
      charge_power: data.chargePower ?? null,
      code: data.code ?? null,
      consumption_power: data.consumptionPower ?? null,
      discharge_power: data.dischargePower ?? null,
      generation_power: data.generationPower ?? null,
      grid_power: data.gridPower ?? null,
      irradiate_intensity: data.irradiateIntensity ?? null,
      last_update_time: data.lastUpdateTime,
      msg: data.msg ?? null,
      purchase_power: data.purchasePower ?? null,
      request_id: data.requestId ?? null,
      wire_power: data.wirePower ?? null,
    });
  }

  /** Ids of measurements older than `timeout`, for the shadow deletion list. */
  async findOlderThanIds(timeout: Date): Promise<string[]> {
    const documents = await this.stationDataModel
      .find({ last_update_time: { $lt: timeout } })
      .lean<{ _id: Types.ObjectId }[]>()
      .exec();
    return documents.map((document) => String(document._id));
  }

  /**
   * Measurements since `now - lastSeconds`, oldest first.
   *
   * Mirrors `StationsDataRepository.get_full_station_data` (back-end), which
   * the stations-data admin routes read. A repository failure yields an
   * empty list, exactly as the legacy `try/except` does.
   */
  async getFullStationData(
    stationId: string,
    lastSeconds: number,
  ): Promise<StationDataSummary[]> {
    try {
      const minDate = new Date(Date.now() - lastSeconds * 1000);
      const documents = await this.stationDataModel
        .find({
          station_id: toObjectId(stationId),
          last_update_time: { $gte: minDate },
        })
        .sort({ last_update_time: 1 })
        .lean<StationDataSchemaClass[]>()
        .exec();
      return documents.map(toStationDataSummary);
    } catch {
      return [];
    }
  }

  /**
   * Full measurement records since `now - lastSeconds`, oldest first.
   *
   * The station-details admin route returns every field of each record, so
   * this keeps the complete camel-case view rather than the summary subset.
   */
  async getFullStationDataRecords(
    stationId: string,
    lastSeconds: number,
  ): Promise<StationDataFullRecord[]> {
    try {
      const minDate = new Date(Date.now() - lastSeconds * 1000);
      const documents = await this.stationDataModel
        .find({
          station_id: toObjectId(stationId),
          last_update_time: { $gte: minDate },
        })
        .sort({ last_update_time: 1 })
        .lean<(StationDataSchemaClass & { _id?: unknown })[]>()
        .exec();
      return documents.map(toStationDataFullRecord);
    } catch {
      return [];
    }
  }

  /**
   * Summary measurements in `[start, end]`, oldest first.
   *
   * Mirrors `StationsDataReadRepository.get_full_station_data_range`, which
   * the stations-data admin route reads for date-range queries.
   */
  async getFullStationDataRange(
    stationId: string,
    start: Date,
    end: Date,
  ): Promise<StationDataSummary[]> {
    const documents = await this.stationDataModel
      .find({
        station_id: toObjectId(stationId),
        last_update_time: { $gte: start, $lte: end },
      })
      .sort({ last_update_time: 1 })
      .lean<StationDataSchemaClass[]>()
      .exec();
    return documents.map(toStationDataSummary);
  }

  /**
   * Measurements in `[start, end]`, oldest first.
   *
   * Mirrors `StationsDataReadRepository.get_full_station_data_range`, which
   * the power-logs generator-time computation reads.
   */
  async getStationDataRange(
    stationId: string,
    start: Date,
    end: Date,
  ): Promise<
    {
      chargePower: number | null;
      generationPower: number | null;
      wirePower: number | null;
      lastUpdateTime: Date | null;
    }[]
  > {
    const documents = await this.stationDataModel
      .find({
        station_id: toObjectId(stationId),
        last_update_time: { $gte: start, $lte: end },
      })
      .sort({ last_update_time: 1 })
      .lean<StationDataSchemaClass[]>()
      .exec();
    return documents.map((document) => ({
      chargePower: document.charge_power ?? null,
      generationPower: document.generation_power ?? null,
      wirePower: document.wire_power ?? null,
      lastUpdateTime: document.last_update_time ?? null,
    }));
  }
}

/**
 * Maps a measurement document to the legacy `to_dict()` shape.
 *
 * Every key the Python `StationData.to_dict()` emitted is present, with the
 * same name, because a template reads them directly
 * (`station.current.battery_soc`). `id` and `station_id` are the two the
 * request binding depends on: `_add_methods` reads
 * `station_data['current']['station_id']`, so dropping either one leaves the
 * station without its `get_average`/`get_ext_grid_state`/… methods and the
 * template fails with `TypeError: not a function`.
 */
function toStationDataRecord(
  document: StationDataSchemaClass & { _id?: unknown },
  timeZone: string,
): StationDataRecord {
  return {
    id: toIdString(document._id),
    station_id: toIdString(document.station_id),
    battery_power: document.battery_power ?? null,
    battery_soc: document.battery_soc ?? null,
    charge_power: document.charge_power ?? null,
    code: document.code ?? null,
    consumption_power: document.consumption_power ?? null,
    discharge_power: document.discharge_power ?? null,
    generation_power: document.generation_power ?? null,
    grid_power: document.grid_power ?? null,
    irradiate_intensity: document.irradiate_intensity ?? null,
    last_update_time:
      document.last_update_time === null ||
      document.last_update_time === undefined
        ? null
        : toIsoInTimeZone(new Date(document.last_update_time), timeZone),
    msg: document.msg ?? null,
    purchase_power: document.purchase_power ?? null,
    request_id: document.request_id ?? null,
    wire_power: document.wire_power ?? null,
  };
}

/** Full camel-case record for the station-details admin route. */
function toStationDataFullRecord(
  document: StationDataSchemaClass & { _id?: unknown },
): StationDataFullRecord {
  return {
    id: toIdString(document._id),
    stationId: toIdString(document.station_id),
    batteryPower: document.battery_power ?? null,
    batterySoc: document.battery_soc ?? null,
    chargePower: document.charge_power ?? null,
    code: document.code ?? null,
    consumptionPower: document.consumption_power ?? null,
    dischargePower: document.discharge_power ?? null,
    generationPower: document.generation_power ?? null,
    gridPower: document.grid_power ?? null,
    irradiateIntensity: document.irradiate_intensity ?? null,
    lastUpdateTime: document.last_update_time ?? null,
    msg: document.msg ?? null,
    purchasePower: document.purchase_power ?? null,
    requestId: document.request_id ?? null,
    wirePower: document.wire_power ?? null,
  };
}

/** Camel-case view of a measurement for internal callers. */
function toStationDataSummary(
  document: StationDataSchemaClass,
): StationDataSummary {
  return {
    batterySoc: document.battery_soc ?? null,
    chargePower: document.charge_power ?? null,
    dischargePower: document.discharge_power ?? null,
    generationPower: document.generation_power ?? null,
    wirePower: document.wire_power ?? null,
    consumptionPower: document.consumption_power ?? null,
    lastUpdateTime: document.last_update_time ?? null,
  };
}

/** Renders an ObjectId the way Pydantic rendered `PydanticObjectId`. */
function toIdString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function toObjectId(value: string): Types.ObjectId | string {
  return isObjectId(value) ? new Types.ObjectId(value) : value;
}
