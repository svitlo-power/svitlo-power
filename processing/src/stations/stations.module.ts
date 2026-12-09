import { Module } from "@nestjs/common";
import { RepositoriesModule } from "../database/repositories/repositories.module.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { StationSyncService } from "./station-sync.service.js";

/**
 * Everything station sync needs.
 *
 * Imported by the scheduler (the 3-hourly tick) and by the internal API
 * module (the on-demand `POST /internal/v1/stations/{id}/sync`), so both
 * paths share one sync implementation (#226).
 */
@Module({
  imports: [RepositoriesModule, MetricsModule],
  providers: [StationSyncService],
  exports: [StationSyncService],
})
export class StationsModule {}
