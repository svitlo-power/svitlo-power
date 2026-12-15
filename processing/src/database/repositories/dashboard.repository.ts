import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  isObjectId,
  resolveLinkId,
  resolveLinkIds,
} from "@svitlo-power/shared-typescript";
import {
  BuildingDocument,
  BuildingSchemaClass,
  StationDocument,
  StationSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model, Types } from "mongoose";

// `resolveLinkId` moved to the shared package so every Phase 6 repository
// resolves Beanie links identically. Re-exported here because existing callers
// import it from this module.
export { resolveLinkId };

export interface BuildingRecord {
  id: string;
  name: Record<string, string>;
  color: string;
  enabled: boolean;
  order: number;
  stationId: string | null;
  reportUserIds: string[];
}

export interface StationRecord {
  id: string;
  stationId: number | null;
  stationName: string | null;
  stationAlias: Record<string, string> | null;
  gridInterconnectionType: string | null;
  connectionStatus: string | null;
  batteryCapacity: number | null;
  dischargeTargetSoc: number | null;
  chargeTargetSoc: number | null;
  enabled: boolean;
  order: number;
}

/** `PowerEstimationStation` view of a station record. */
export function toPowerEstimationStation(station: StationRecord | null): {
  discharge_target_soc?: number | null;
  charge_target_soc?: number | null;
} | null {
  if (station === null) return null;
  return {
    discharge_target_soc: station.dischargeTargetSoc,
    charge_target_soc: station.chargeTargetSoc,
  };
}

/**
 * Access to buildings and their bound stations.
 *
 * Reads mirror `DashboardReadRepository.get_buildings` and
 * `StationsReadRepository.get_stations` from `shared/python`; the write
 * methods mirror `DashboardRepository` from the back-end (Phase 6.2b, #218).
 */
@Injectable()
export class DashboardRepository {
  constructor(
    @InjectModel("Building")
    private readonly buildingModel: Model<BuildingDocument>,
    @InjectModel("Station")
    private readonly stationModel: Model<StationDocument>,
  ) {}

  /**
   * Lists buildings, enabled-only by default, ordered by `order` exactly like
   * the Python repository (`Building.find(query).sort(Building.order)`).
   */
  async getBuildings(
    ids?: string[] | null,
    all = false,
  ): Promise<BuildingRecord[]> {
    const filter: Record<string, unknown> = {};
    if (ids !== undefined && ids !== null) {
      // Validate before constructing ObjectIds: `new Types.ObjectId(id)`
      // throws on anything that is not a 24-char hex string.
      filter._id = {
        $in: ids.filter(isObjectId).map((id) => new Types.ObjectId(id)),
      };
    } else if (!all) {
      filter.enabled = true;
    }

    const documents = await this.buildingModel
      .find(filter)
      .lean<(BuildingSchemaClass & { _id: unknown })[]>()
      .sort({ order: 1 })
      .exec();

    return documents.map((document) => toBuildingRecord(document));
  }

  /** Resolves the stations referenced by the given building ids. */
  async getStationsByIds(ids: string[]): Promise<Map<string, StationRecord>> {
    const unique = [...new Set(ids.filter((id) => isObjectId(id)))];
    if (unique.length === 0) return new Map();

    const documents = await this.stationModel
      .find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } })
      .lean<(StationSchemaClass & { _id: unknown })[]>()
      .exec();

    return new Map(
      documents.map((document) => [
        String(document._id),
        toStationRecord(document),
      ]),
    );
  }

  /**
   * Loads one building by document id, or null when absent.
   *
   * Mirrors `DashboardReadRepository.get_building`, which the admin edit
   * route uses. The `station` and `report_users` links are resolved to ids
   * exactly as {@link getBuildings} resolves them.
   */
  async getBuildingById(id: string): Promise<BuildingRecord | null> {
    if (!isObjectId(id)) return null;
    const document = await this.buildingModel
      .findById(new Types.ObjectId(id))
      .lean<(BuildingSchemaClass & { _id: unknown }) | null>()
      .exec();
    return document === null ? null : toBuildingRecord(document);
  }

  /**
   * Loads a single station by document id.
   *
   * Mirrors `StationsReadRepository.get_station`, which the discharge estimate
   * uses to read `battery_capacity`.
   */
  async getStationById(id: string): Promise<StationRecord | null> {
    if (!isObjectId(id)) return null;
    const document = await this.stationModel
      .findById(new Types.ObjectId(id))
      .lean<(StationSchemaClass & { _id: unknown }) | null>()
      .exec();
    return document === null ? null : toStationRecord(document);
  }

  /**
   * Loads the building bound to a station.
   *
   * Mirrors `DashboardReadRepository.get_building_by_station_id`, which the
   * external grid state request uses to find the reporter users.
   *
   * `Building.station` is a Beanie `Link[Station]`, stored as a DBRef
   * (`{ $ref: "stations", $id: ObjectId }`), not a bare ObjectId — Beanie
   * resolves the link on read, so the Python `Building.station.id == …`
   * query matches the DBRef's `$id`. Querying by the bare ObjectId never
   * matches, the building comes back null, and `get_ext_grid_state()`
   * silently resolves to `false`. The `$or` also covers buildings written
   * with a bare ObjectId, which `resolveLinkId` accepts on read.
   */
  /**
   * Creates a building. `station`/`report_users` arrive as DBRefs
   * (`toLinkRef` in the service) so Beanie rollback reads resolve them;
   * see `repository.utils.ts`.
   */
  async createBuilding(
    data: Omit<BuildingSchemaClass, "_id">,
  ): Promise<BuildingRecord> {
    const created = await this.buildingModel.create(data);
    return toBuildingRecord(
      created.toObject() as BuildingSchemaClass & { _id: unknown },
    );
  }

  /** Replaces a building's editable fields; null when absent or malformed. */
  async editBuilding(
    id: string,
    data: Omit<BuildingSchemaClass, "_id">,
  ): Promise<BuildingRecord | null> {
    if (!isObjectId(id)) return null;
    const document = await this.buildingModel
      .findByIdAndUpdate(id, { $set: data }, { returnDocument: "after" })
      .lean<(BuildingSchemaClass & { _id: unknown }) | null>()
      .exec();
    return document === null ? null : toBuildingRecord(document);
  }

  /** Deletes a building; false when absent or malformed. */
  async deleteBuilding(id: string): Promise<boolean> {
    if (!isObjectId(id)) return false;
    const result = await this.buildingModel.deleteOne({ _id: id });
    return result.deletedCount > 0;
  }

  /** Renumbers `order` 1..n in the given sequence, as the legacy delete does. */
  async reorderBuildings(buildings: BuildingRecord[]): Promise<void> {
    await Promise.all(
      buildings.map((building, index) =>
        this.buildingModel.updateOne(
          { _id: building.id },
          { $set: { order: index + 1 } },
        ),
      ),
    );
  }

  async getBuildingByStationId(
    stationId: string,
  ): Promise<{ reportUserIds: string[] } | null> {
    if (!isObjectId(stationId)) return null;
    const oid = new Types.ObjectId(stationId);
    const document = await this.buildingModel
      .findOne({
        $or: [{ station: oid }, { "station.$id": oid }, { "station.oid": oid }],
      })
      .lean<(BuildingSchemaClass & { _id: unknown }) | null>()
      .exec();
    return document === null
      ? null
      : { reportUserIds: resolveLinkIds(document.report_users) };
  }
}

function toBuildingRecord(
  document: BuildingSchemaClass & { _id: unknown },
): BuildingRecord {
  return {
    id: String(document._id),
    name: document.name ?? {},
    color: document.color,
    enabled: document.enabled,
    order: document.order,
    stationId: resolveLinkId(document.station),
    reportUserIds: resolveLinkIds(document.report_users),
  };
}

function toStationRecord(
  document: StationSchemaClass & { _id: unknown },
): StationRecord {
  return {
    id: String(document._id),
    stationId: document.station_id ?? null,
    stationName: document.station_name ?? null,
    stationAlias: document.station_alias ?? null,
    gridInterconnectionType: document.grid_interconnection_type ?? null,
    connectionStatus: document.connection_status ?? null,
    batteryCapacity: document.battery_capacity ?? null,
    dischargeTargetSoc: document.discharge_target_soc ?? null,
    chargeTargetSoc: document.charge_target_soc ?? null,
    enabled: document.enabled,
    order: document.order,
  };
}
