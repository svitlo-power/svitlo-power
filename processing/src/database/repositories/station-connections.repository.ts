import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isObjectId } from "@svitlo-power/shared-typescript";
import {
  StationConnectionDocument,
  StationConnectionSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import { documentId, LeanDocument, toObjectId } from "./repository.utils.js";

/**
 * `StationConnection` view.
 *
 * `appSecret` and `password` are **Fernet ciphertext**. Decrypt them with
 * `SecretCipher`; never log or return them as plaintext.
 */
export interface StationConnectionRecord {
  id: string;
  name: string;
  baseUrl: string;
  appId: string;
  appSecret: string;
  email: string;
  password: string;
  syncStationsOnPoll: boolean;
}

/**
 * Access to `station_connections`.
 *
 * Mirrors `StationConnectionsRepository` from `back-end/app/repositories/
 * implementations/station_connections.py`. The list is sorted by `name` and is
 * **not paginated**.
 */
@Injectable()
export class StationConnectionsRepository {
  constructor(
    @InjectModel("StationConnection")
    private readonly model: Model<StationConnectionDocument>,
  ) {}

  async getConnections(): Promise<StationConnectionRecord[]> {
    const documents = await this.model
      .find()
      .sort({ name: 1 })
      .lean<LeanDocument<StationConnectionSchemaClass>[]>()
      .exec();
    return documents.map(toStationConnectionRecord);
  }

  async getConnection(
    connectionId: string,
  ): Promise<StationConnectionRecord | null> {
    if (!isObjectId(connectionId)) return null;
    const document = await this.model
      .findById(connectionId)
      .lean<LeanDocument<StationConnectionSchemaClass> | null>()
      .exec();
    return document === null ? null : toStationConnectionRecord(document);
  }

  async addConnection(
    connection: Omit<StationConnectionSchemaClass, "_id">,
  ): Promise<StationConnectionRecord> {
    const created = await this.model.create(connection);
    return toStationConnectionRecord(
      created.toObject() as LeanDocument<StationConnectionSchemaClass>,
    );
  }

  async saveConnection(
    connection: Partial<StationConnectionSchemaClass> & { _id: unknown },
  ): Promise<void> {
    const { _id, ...rest } = connection;
    await this.model.updateOne({ _id: toObjectId(_id) }, { $set: rest });
  }

  async deleteConnection(connectionId: string): Promise<void> {
    await this.model.deleteOne({ _id: toObjectId(connectionId) });
  }

  async count(): Promise<number> {
    return this.model.countDocuments();
  }

  /** Connection id to display name, for resolving station `connectionName`. */
  async getConnectionNames(): Promise<Map<string, string>> {
    const connections = await this.getConnections();
    return new Map(
      connections.map((connection) => [connection.id, connection.name]),
    );
  }
}

function toStationConnectionRecord(
  document: LeanDocument<StationConnectionSchemaClass>,
): StationConnectionRecord {
  return {
    id: documentId(document),
    name: document.name,
    baseUrl: document.base_url,
    appId: document.app_id,
    appSecret: document.app_secret,
    email: document.email,
    password: document.password,
    syncStationsOnPoll: document.sync_stations_on_poll,
  };
}
