import { Module } from "@nestjs/common";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { StationConnectionSeederService } from "./station-connection-seeder.service.js";
import { StationSyncService } from "./station-sync.service.js";

/**
 * Everything station sync needs.
 *
 * Imported by the scheduler (the 3-hourly tick) and by the internal API
 * module (the on-demand `POST /internal/v1/stations/{id}/sync`), so both
 * paths share one sync implementation (#226). The seeder runs on module
 * init (#218): importing this module seeds the default Deye connection.
 */
@Module({
  imports: [RepositoriesModule, MetricsModule],
  providers: [StationSyncService, StationConnectionSeederService],
  exports: [StationSyncService],
})
export class StationsModule {}
