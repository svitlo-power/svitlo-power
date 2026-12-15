import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import type { DeyeStation } from "@svitlo-power/shared-typescript";
import { isObjectId } from "@svitlo-power/shared-typescript";
import {
  StationDocument,
  StationSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import { LeanDocument, documentId, toObjectId } from "./repository.utils.js";

/** A station as the Deye polling job sees it. */
export interface StationRecord {
  /** Mongo `_id` — the key `StationData.station_id` stores. */
  id: string;
  /** Deye station id, used for API calls. */
  stationId: number | null;
  connectionId: string | null;
}

/**
 * Full admin view of a station, mirroring the legacy
 * `POST /api/stations/stations` response item.
 *
 * `connectionName` is resolved by the caller from the station-connections
 * repository, exactly as the legacy route resolves it.
 */
export interface StationAdminRecord {
  id: string;
  /** Deye station id, used for API calls. */
  stationId: number | null;
  stationName: string | null;
  stationAlias: Record<string, string> | null;
  connectionStatus: string | null;
  gridInterconnectionType: string | null;
  lastUpdateTime: Date | null;
  installedCapacity: number | null;
  batteryCapacity: number;
  dischargeTargetSoc: number | null;
  chargeTargetSoc: number | null;
  enabled: boolean;
  order: number;
  connectionId: string | null;
  connectionName: string | null;
}

/**
 * Access to stations.
 *
 * Reads mirror `StationsReadRepository.get_stations` from `shared/python`;
 * {@link addStation} mirrors `StationsRepository.add_station` from the
 * back-end, which the 3-hourly station sync and the on-demand sync write
 * through (#226).
 */
@Injectable()
export class StationsRepository {
  private readonly logger = new Logger(StationsRepository.name);

  constructor(
    @InjectModel("Station")
    private readonly model: Model<StationDocument>,
  ) {}

  /** All stations, with their Deye id and connection. */
  async getStations(): Promise<StationRecord[]> {
    const documents = await this.model
      .find()
      .lean<LeanDocument<StationSchemaClass>[]>()
      .exec();
    return documents.map(toStationRecord);
  }

  /**
   * All stations for the admin list, `order`-sorted.
   *
   * Mirrors `StationsReadRepository.get_stations(all=True)` plus the legacy
   * route's `connectionName` resolution and `batteryCapacity or 0.0`
   * default. `connectionNames` maps connection id to display name.
   */
  async getAdminStations(
    connectionNames: Map<string, string>,
  ): Promise<StationAdminRecord[]> {
    const documents = await this.model
      .find()
      .sort({ order: 1 })
      .lean<LeanDocument<StationSchemaClass>[]>()
      .exec();
    return documents.map((document) =>
      toStationAdminRecord(document, connectionNames),
    );
  }

  /** One station for the admin view, or null when absent or malformed. */
  async getAdminStation(
    stationId: string,
    connectionNames: Map<string, string>,
  ): Promise<StationAdminRecord | null> {
    if (!isObjectId(stationId)) return null;
    const document = await this.model
      .findById(stationId)
      .lean<LeanDocument<StationSchemaClass> | null>()
      .exec();
    return document === null
      ? null
      : toStationAdminRecord(document, connectionNames);
  }

  /** One station by its Mongo `_id`, or null when absent or malformed. */
  async getStation(stationId: string): Promise<StationRecord | null> {
    if (!isObjectId(stationId)) return null;
    const document = await this.model
      .findById(stationId)
      .lean<LeanDocument<StationSchemaClass> | null>()
      .exec();
    return document === null ? null : toStationRecord(document);
  }

  /**
   * The admin-editable fields of one station, raw (no response defaulting:
   * `batteryCapacity` stays null when unset, unlike the admin view's
   * null→0). Used for the mutation existence check and audit snapshot.
   */
  async getStationForWrite(stationId: string): Promise<{
    enabled: boolean;
    order: number;
    batteryCapacity: number | null;
    stationAlias: Record<string, string> | null;
    dischargeTargetSoc: number | null;
    chargeTargetSoc: number | null;
  } | null> {
    if (!isObjectId(stationId)) return null;
    const document = await this.model
      .findById(stationId)
      .lean<LeanDocument<StationSchemaClass> | null>()
      .exec();
    if (document === null) return null;
    return {
      enabled: document.enabled,
      order: document.order,
      batteryCapacity: document.battery_capacity ?? null,
      stationAlias: document.station_alias ?? null,
      dischargeTargetSoc: document.discharge_target_soc ?? null,
      chargeTargetSoc: document.charge_target_soc ?? null,
    };
  }

  /**
   * Applies the admin-editable fields to a station, verbatim.
   *
   * SOC-override normalization (a value equal to the global setting is
   * stored as null, meaning "use the setting") happens in the caller —
   * `AdminMutationService.updateStation` — before this write, so the
   * audit diff records the normalized values. Callers must normalize
   * first. Returns false when the station is absent or malformed.
   */
  async editStation(
    stationId: string,
    data: {
      enabled: boolean;
      order: number;
      batteryCapacity: number | null;
      stationAlias: Record<string, string> | null;
      dischargeTargetSoc: number | null;
      chargeTargetSoc: number | null;
    },
  ): Promise<boolean> {
    if (!isObjectId(stationId)) return false;
    const result = await this.model.updateOne(
      { _id: stationId },
      {
        $set: {
          enabled: data.enabled,
          order: data.order,
          battery_capacity: data.batteryCapacity,
          station_alias: data.stationAlias,
          discharge_target_soc: data.dischargeTargetSoc,
          charge_target_soc: data.chargeTargetSoc,
        },
      },
    );
    return result.matchedCount > 0;
  }

  /** Stations bound to a connection (the delete guard), or 0 when malformed. */
  async countByConnection(connectionId: string): Promise<number> {
    if (!isObjectId(connectionId)) return 0;
    return this.model.countDocuments({ connection_id: connectionId });
  }

  /**
   * Attaches every station without a connection to `connectionId`. Mirrors
   * `StationsRepository.assign_connection_to_unassigned` (startup seeding).
   */
  async assignConnectionToUnassigned(connectionId: string): Promise<void> {
    await this.model.updateMany(
      { connection_id: null },
      { $set: { connection_id: toObjectId(connectionId) } },
    );
  }

  /** One station by its Deye `station_id`, or null when absent. */
  async getStationByDeyeId(
    deyeStationId: number,
  ): Promise<StationRecord | null> {
    const document = await this.model
      .findOne({ station_id: deyeStationId })
      .lean<LeanDocument<StationSchemaClass> | null>()
      .exec();
    return document === null ? null : toStationRecord(document);
  }

  /**
   * Inserts or updates one station from its Deye listing entry.
   *
   * Ported from `StationsRepository.add_station`: a new station is inserted
   * with `order = max(order) + 1` and every Deye field mapped; an existing
   * station (matched on the Deye `station_id`) has only `connection_status`,
   * `grid_interconnection_type`, `last_update_time` and `connection_id`
   * refreshed. A failure is logged and swallowed, exactly as the legacy
   * `try/except` does, so one bad station cannot abort the sync.
   *
   * Returns the stored station record, or null when the write failed.
   */
  async addStation(
    station: DeyeStation,
    connectionId: string,
  ): Promise<StationRecord | null> {
    try {
      const maxStation = await this.model
        .findOne()
        .sort({ order: -1 })
        .lean<LeanDocument<StationSchemaClass> | null>()
        .exec();
      const maxOrder = maxStation?.order ?? 0;

      const existing = await this.model
        .findOne({ station_id: station.id })
        .lean<LeanDocument<StationSchemaClass> | null>()
        .exec();

      if (existing === null) {
        const created = await this.model.create({
          station_id: station.id,
          station_name: station.name,
          connection_status: station.connectionStatus ?? null,
          contact_phone: station.contactPhone ?? null,
          created_date: fromTimestamp(station.createdDate),
          grid_interconnection_type: station.gridInterconnectionType ?? null,
          installed_capacity: station.installedCapacity ?? null,
          location_address: station.locationAddress ?? null,
          location_lat: station.locationLat ?? null,
          location_lng: station.locationLng ?? null,
          owner_name: station.ownerName ?? null,
          region_nation_id: station.regionNationId ?? null,
          region_timezone: station.regionTimezone ?? null,
          generation_power: station.generationPower ?? null,
          last_update_time: fromTimestamp(station.lastUpdateTime),
          start_operating_time: fromTimestamp(station.startOperatingTime),
          order: maxOrder + 1,
          connection_id: toObjectId(connectionId),
        });
        return toStationRecord(
          created.toObject() as LeanDocument<StationSchemaClass>,
        );
      }

      await this.model.updateOne(
        { _id: existing._id },
        {
          $set: {
            connection_status: station.connectionStatus ?? null,
            grid_interconnection_type: station.gridInterconnectionType ?? null,
            last_update_time: fromTimestamp(station.lastUpdateTime),
            connection_id: toObjectId(connectionId),
          },
        },
      );
      return toStationRecord(existing);
    } catch (error) {
      this.logger.error(`Error inserting station: ${(error as Error).message}`);
      return null;
    }
  }
}

/**
 * Converts a Deye epoch-seconds timestamp to a Date, mirroring
 * `datetime.fromtimestamp(ts, timezone.utc)`. A missing timestamp stays null,
 * as the legacy `Optional[float]` fields do.
 */
function fromTimestamp(seconds: number | null | undefined): Date | null {
  return seconds === null || seconds === undefined
    ? null
    : new Date(seconds * 1000);
}

function toStationRecord(
  document: LeanDocument<StationSchemaClass>,
): StationRecord {
  return {
    id: documentId(document),
    stationId: document.station_id ?? null,
    connectionId: document.connection_id
      ? String(document.connection_id)
      : null,
  };
}

function toStationAdminRecord(
  document: LeanDocument<StationSchemaClass>,
  connectionNames: Map<string, string>,
): StationAdminRecord {
  const connectionId = document.connection_id
    ? String(document.connection_id)
    : null;
  return {
    id: documentId(document),
    stationId: document.station_id ?? null,
    stationName: document.station_name ?? null,
    stationAlias: document.station_alias ?? null,
    connectionStatus: document.connection_status ?? null,
    gridInterconnectionType: document.grid_interconnection_type ?? null,
    lastUpdateTime: document.last_update_time ?? null,
    installedCapacity: document.installed_capacity ?? null,
    batteryCapacity: document.battery_capacity ?? 0,
    dischargeTargetSoc: document.discharge_target_soc ?? null,
    chargeTargetSoc: document.charge_target_soc ?? null,
    enabled: document.enabled,
    order: document.order,
    connectionId,
    connectionName:
      connectionId === null
        ? null
        : (connectionNames.get(connectionId) ?? null),
  };
}
