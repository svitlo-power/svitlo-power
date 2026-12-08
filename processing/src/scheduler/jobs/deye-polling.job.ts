import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../../config/processing.config.js";
import { MetricsService } from "../../metrics/metrics.service.js";
import { DEYE_POLLING_LEASE } from "../../tokens.js";
import { ProcessingLease } from "../../lease/processing-lease.service.js";
import {
  BaseDeyeClient,
  DeyeCredentials,
} from "@svitlo-power/shared-typescript";
import { SecretCipher } from "@svitlo-power/shared-typescript";
import { StationConnectionsRepository } from "../../database/repositories/station-connections.repository.js";
import { StationsRepository } from "../../database/repositories/stations.repository.js";
import { StationsDataRepository } from "../../database/repositories/stations-data.repository.js";

/** Outcome of one Deye polling tick, for logs and tests. */
export interface DeyePollingTickResult {
  /** Connections the tick evaluated. */
  considered: number;
  /** Stations whose data was written. */
  stationsUpdated: number;
  /** Connections skipped due to a SECRET_KEY mismatch. */
  secretKeyMismatches: number;
  /** True when this replica skipped the tick. */
  skipped: boolean;
}

/**
 * The Processor's Deye polling job.
 *
 * Ported from `back-end/app/jobs/stations.py` -> `check_deye_status` and
 * `StationsService.sync_stations_data`. Every `StationConnection` is polled
 * with its own decrypted credentials; a `SECRET_KEY` mismatch fails loudly
 * (a `SecretCipherError`) rather than yielding null credentials.
 *
 * `@nestjs/schedule` is in-process, so every replica ticks; the
 * {@link ProcessingLease} makes the work single-writer.
 */
@Injectable()
export class DeyePollingJob {
  private readonly logger = new Logger(DeyePollingJob.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    @Inject(DEYE_POLLING_LEASE)
    private readonly lease: ProcessingLease,
    private readonly connections: StationConnectionsRepository,
    private readonly stations: StationsRepository,
    private readonly stationData: StationsDataRepository,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Builds the recurring task that drives the Deye polling interval.
   *
   * A `setInterval` rather than a cron expression: the legacy cadence is
   * `DEYE_FETCH_INTERVAL` seconds (default 120), which a 5-field cron cannot
   * express.
   */
  schedule(
    intervalMs: number,
    run: () => Promise<DeyePollingTickResult | null>,
  ): NodeJS.Timeout {
    const timer = setInterval(() => {
      void run();
    }, intervalMs);
    timer.unref?.();
    return timer;
  }

  /** Runs one Deye polling tick. */
  async run(): Promise<DeyePollingTickResult> {
    const result: DeyePollingTickResult = {
      considered: 0,
      stationsUpdated: 0,
      secretKeyMismatches: 0,
      skipped: false,
    };

    if (!this.config.capabilities.deyePolling) {
      // The back-end owns Deye polling while the flag is off.
      result.skipped = true;
      return result;
    }

    if (!this.lease.isHolder && !(await this.lease.acquire())) {
      this.logger.warn("Skipping Deye polling: lease not held");
      result.skipped = true;
      return result;
    }

    // The lease TTL is shorter than a slow tick, so it is renewed for as long
    // as this tick runs. `startScoped()` so the renewal is dropped when the
    // tick ends: an idle replica must not keep a lease alive.
    this.lease.startScoped();
    try {
      return await this.pollConnections(result);
    } finally {
      this.lease.stopRenewing();
    }
  }

  private async pollConnections(
    result: DeyePollingTickResult,
  ): Promise<DeyePollingTickResult> {
    const startedAt = process.hrtime.bigint();
    const connectionDocs = await this.connections.getConnections();

    // Index stations by connection id so each connection only polls its own
    // stations. `station.connection_id` references `station_connections._id`.
    const allStations = await this.stations.getStations();
    const stationsByConnection = new Map<string, typeof allStations>();
    for (const station of allStations) {
      const key = station.connectionId ?? "";
      const list = stationsByConnection.get(key) ?? [];
      list.push(station);
      stationsByConnection.set(key, list);
    }

    for (const connection of connectionDocs) {
      result.considered += 1;
      let cipher: SecretCipher;
      try {
        cipher = new SecretCipher(this.config.secretKey);
      } catch {
        // SECRET_KEY is not configured: every connection fails.
        result.secretKeyMismatches += connectionDocs.length;
        this.metrics.deyePollingError("secret-key-missing");
        continue;
      }

      let appSecret: string;
      let password: string;
      try {
        appSecret = cipher.decrypt(connection.appSecret);
        password = cipher.decrypt(connection.password);
      } catch {
        // A SECRET_KEY mismatch is a configuration error: surface it loudly
        // instead of silently yielding no data.
        result.secretKeyMismatches += 1;
        this.metrics.deyePollingError("secret-key-mismatch");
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
      const client = new BaseDeyeClient(creds);
      try {
        await client.init();
        const stations = stationsByConnection.get(connection.id) ?? [];
        for (const station of stations) {
          if (station.stationId === null) continue;
          const data = await client.getStationData(station.stationId);
          if (data === null || !data.success) continue;
          await this.stationData.addStationData(station.id, {
            batteryPower: data.battery_power as number | undefined,
            batterySoc: data.battery_soc as number | undefined,
            chargePower: data.charge_power as number | undefined,
            code: data.code as string | undefined,
            consumptionPower: data.consumption_power as number | undefined,
            dischargePower: data.discharge_power as number | undefined,
            generationPower: data.generation_power as number | undefined,
            gridPower: data.grid_power as number | undefined,
            irradiateIntensity: data.irradiate_intensity as number | undefined,
            lastUpdateTime: new Date((data.last_update_time as number) * 1000),
            msg: data.msg as string | undefined,
            purchasePower: data.purchase_power as number | undefined,
            requestId: data.request_id as string | undefined,
            wirePower: data.wire_power as number | undefined,
          });
          result.stationsUpdated += 1;
        }
      } finally {
        await client.shutdown();
      }
    }

    this.metrics.observeDeyePollingDuration(
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );
    this.logger.log(
      `Deye polling tick: considered=${result.considered} stationsUpdated=${result.stationsUpdated} secretKeyMismatches=${result.secretKeyMismatches}`,
    );
    return result;
  }
}
