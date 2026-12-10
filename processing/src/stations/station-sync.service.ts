import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import {
  BaseDeyeClient,
  SecretCipher,
  type DeyeClient,
  type DeyeCredentials,
} from "@svitlo-power/shared-typescript";
import { processingConfig } from "../config/processing.config.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import {
  StationsRepository,
  type StationRecord,
} from "../database/repositories/stations.repository.js";
import { MetricsService } from "../metrics/metrics.service.js";

/** Outcome of one station sync, for logs, metrics and tests. */
export interface StationSyncResult {
  /** Connections the sync evaluated. */
  considered: number;
  /** Stations inserted (new Deye ids). */
  inserted: number;
  /** Stations updated (known Deye ids). */
  updated: number;
  /** Stations whose write failed. */
  failed: number;
  /** Connections skipped due to a SECRET_KEY mismatch. */
  secretKeyMismatches: number;
  /** Connections whose Deye call failed; the rest of the sync still ran. */
  connectionFailures: number;
}

/** Page size for the Deye station list, matching the legacy client default. */
const STATION_LIST_PAGE_SIZE = 30;

/**
 * Builds a Deye client for one connection's decrypted credentials.
 *
 * Injectable so tests can substitute a fake client without HTTP.
 */
export type DeyeClientFactory = (creds: DeyeCredentials) => DeyeClient;

export const defaultDeyeClientFactory: DeyeClientFactory = (creds) =>
  new BaseDeyeClient(creds);

/**
 * The Processor's station sync.
 *
 * Ported from `StationsService.sync_stations`: for each selected connection,
 * list its Deye stations and upsert them through
 * {@link StationsRepository.addStation}. A `SECRET_KEY` mismatch fails loudly
 * (counted, logged) rather than silently yielding no stations, exactly as
 * the Deye polling job does (#219).
 *
 * The snapshot rebuild is the caller's job: the scheduled tick and the
 * on-demand endpoint both request one through `RefreshCoordinator` after a
 * successful sync, mirroring the legacy inline `refresh_and_publish()`.
 */
@Injectable()
export class StationSyncService {
  private readonly logger = new Logger(StationSyncService.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly connections: StationConnectionsRepository,
    private readonly stations: StationsRepository,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Syncs the given connections, or every connection when `connectionIds` is
   * null. Mirrors `sync_stations(connection_ids=None)`.
   */
  async syncStations(
    connectionIds: string[] | null,
    clientFactory: DeyeClientFactory = defaultDeyeClientFactory,
  ): Promise<StationSyncResult> {
    const result: StationSyncResult = {
      considered: 0,
      inserted: 0,
      updated: 0,
      failed: 0,
      secretKeyMismatches: 0,
      connectionFailures: 0,
    };
    const startedAt = process.hrtime.bigint();

    const cipher = new SecretCipher(this.config.secretKey);
    const connectionDocs = await this.connections.getConnections();

    for (const connection of connectionDocs) {
      if (connectionIds !== null && !connectionIds.includes(connection.id)) {
        continue;
      }
      result.considered += 1;

      let appSecret: string;
      let password: string;
      try {
        appSecret = cipher.decrypt(connection.appSecret);
        password = cipher.decrypt(connection.password);
      } catch {
        result.secretKeyMismatches += 1;
        this.metrics.stationSyncError("secret-key-mismatch");
        this.logger.error(
          `Cannot decrypt credentials of Deye connection '${connection.name}' ` +
            `(${connection.id}): SECRET_KEY mismatch`,
        );
        continue;
      }

      const creds: DeyeCredentials = {
        baseUrl: connection.baseUrl,
        appId: connection.appId,
        appSecret,
        email: connection.email,
        password,
      };
      const client = clientFactory(creds);
      try {
        await client.init();
        await this.syncConnectionStations(client, connection, result);
      } catch (error) {
        // One dead connection must not abort the rest of the sync: station
        // sync is the path that discovers new stations, so a failure here
        // would silently block every later connection.
        result.connectionFailures += 1;
        this.metrics.stationSyncError("connection-failed");
        this.logger.error(
          `Station sync failed for connection '${connection.name}' (${connection.id}): ${(error as Error).message}`,
        );
      } finally {
        await client.shutdown();
      }
    }

    this.metrics.observeStationSyncDuration(
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );
    this.logger.log(
      `Station sync: considered=${result.considered} inserted=${result.inserted} updated=${result.updated} failed=${result.failed} secretKeyMismatches=${result.secretKeyMismatches} connectionFailures=${result.connectionFailures}`,
    );
    return result;
  }

  /**
   * Syncs every station of one connection, paging through the Deye list
   * until `total` is covered.
   *
   * The legacy client fetched only the first page (30 stations); a
   * connection with more silently never synced the rest. Paging here keeps
   * the port honest: `total` from the first page bounds the walk, and an
   * empty page stops it even if `total` disagrees.
   */
  private async syncConnectionStations(
    client: DeyeClient,
    connection: { id: string; name: string },
    result: StationSyncResult,
  ): Promise<void> {
    let page = 1;
    let total: number | null = null;
    for (;;) {
      const list = await client.getStationList(page, STATION_LIST_PAGE_SIZE);
      if (list === null || !list.success) {
        this.logger.warn(
          `Station sync: Deye station list unavailable for connection '${connection.name}' (page ${page})`,
        );
        return;
      }
      total ??= list.total;
      if (list.stationList.length === 0) return;

      for (const station of list.stationList) {
        const before = await this.stations.getStationByDeyeId(station.id);
        const stored = await this.stations.addStation(station, connection.id);
        if (stored === null) {
          result.failed += 1;
          this.metrics.stationSyncStations("failed", 1);
        } else if (before === null) {
          result.inserted += 1;
          this.metrics.stationSyncStations("inserted", 1);
        } else {
          result.updated += 1;
          this.metrics.stationSyncStations("updated", 1);
        }
      }

      if (page * STATION_LIST_PAGE_SIZE >= total) return;
      page += 1;
    }
  }

  /**
   * Syncs the connection that owns one station, then returns the station as
   * stored. Backs `POST /internal/v1/stations/{id}/sync`, where `{id}` is the
   * station's Mongo `_id` — the id every other station route uses.
   *
   * Returns null when the station does not exist or has no connection.
   */
  async syncStationById(
    stationId: string,
    clientFactory: DeyeClientFactory = defaultDeyeClientFactory,
  ): Promise<StationRecord | null> {
    const station = await this.stations.getStation(stationId);
    if (station === null || station.connectionId === null) {
      return null;
    }
    await this.syncStations([station.connectionId], clientFactory);
    return this.stations.getStation(stationId);
  }
}
