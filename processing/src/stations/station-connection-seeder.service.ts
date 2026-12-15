import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { SecretCipher } from "@svitlo-power/shared-typescript";
import { processingConfig } from "../config/processing.config.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import { StationsRepository } from "../database/repositories/stations.repository.js";

/**
 * Seeds the default Deye connection from the legacy `DEYE_*` env config
 * when `station_connections` is empty, then attaches unassigned stations
 * to the first connection. Mirrors `StationConnectionsService._migrate` in
 * the Python back-end, which keeps the same writes behind
 * `FEATURE_STATION_CONNECTIONS_VIA_PROCESSING` for rollback (#218).
 *
 * Runs on module init; a failure is logged rather than failing startup —
 * the service must still come up (health, reads) on a seeding problem.
 */
@Injectable()
export class StationConnectionSeederService implements OnModuleInit {
  private readonly logger = new Logger(StationConnectionSeederService.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly stationConnections: StationConnectionsRepository,
    private readonly stations: StationsRepository,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.seed();
    } catch (error) {
      this.logger.error(
        `Station connection seeding failed: ${(error as Error).message}`,
      );
    }
  }

  async seed(): Promise<void> {
    // Only seed while the back-end has handed station-connection writes to
    // the Processing; on rollback the back-end seeds alone, so the two
    // processes cannot race to insert a "Default" row.
    if (!this.config.stationConnectionsViaProcessing) return;

    if ((await this.stationConnections.count()) === 0) {
      const required = [
        this.config.deyeBaseUrl,
        this.config.deyeAppId,
        this.config.deyeAppSecret,
        this.config.deyeEmail,
        this.config.deyePassword,
      ];
      if (!required.every(Boolean)) return;

      // Re-check immediately before inserting: another process may have
      // seeded between the first count and now.
      if ((await this.stationConnections.count()) === 0) {
        const cipher = new SecretCipher(this.config.secretKey);
        await this.stationConnections.addConnection({
          name: "Default",
          base_url: this.config.deyeBaseUrl,
          app_id: this.config.deyeAppId,
          app_secret: cipher.encrypt(this.config.deyeAppSecret),
          email: this.config.deyeEmail,
          password: cipher.encrypt(this.config.deyePassword),
          sync_stations_on_poll: this.config.deyeSyncStationsOnPoll,
        } as never);
        this.logger.log("Created 'Default' Deye connection from env config");
      }
    }

    const connections = await this.stationConnections.getConnections();
    if (connections.length > 0) {
      await this.stations.assignConnectionToUnassigned(connections[0].id);
    }
  }
}
