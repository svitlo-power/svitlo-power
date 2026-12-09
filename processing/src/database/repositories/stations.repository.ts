import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  StationDocument,
  StationSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import { LeanDocument, documentId } from "./repository.utils.js";

/** A station as the Deye polling job sees it. */
export interface StationRecord {
  /** Mongo `_id` — the key `StationData.station_id` stores. */
  id: string;
  /** Deye station id, used for API calls. */
  stationId: number | null;
  connectionId: string | null;
}

/**
 * Read-only access to stations.
 *
 * Mirrors `StationsReadRepository.get_stations` from `shared/python`.
 */
@Injectable()
export class StationsRepository {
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
