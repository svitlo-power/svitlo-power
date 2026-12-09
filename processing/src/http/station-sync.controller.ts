import {
  BadGatewayException,
  Controller,
  Logger,
  NotFoundException,
  Param,
  Post,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { StationSyncService } from "../stations/station-sync.service.js";
import { RefreshCoordinator } from "../triggers/refresh-coordinator.service.js";
import { MetricsService } from "../metrics/metrics.service.js";
import {
  ErrorResponseDto,
  StationSyncResponseDto,
} from "./internal-api.dto.js";

/** Refresh reason published after an on-demand station sync. */
const STATION_CHANGE_REASON = "station-change";

/**
 * On-demand station sync.
 *
 * `POST /internal/v1/stations/{id}/sync` syncs the Deye connection that owns
 * the station and returns the station as stored. `{id}` is the station's
 * Mongo `_id` — the id every other station route uses (`Station._id`, not
 * the Deye `station_id` the API calls use).
 *
 * Added in 6.3b (#226), reusing the ported Deye client. The legacy back-end
 * has no equivalent route; the scheduled sync is the only legacy path.
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1/stations")
export class StationSyncController {
  private readonly logger = new Logger(StationSyncController.name);

  constructor(
    private readonly sync: StationSyncService,
    private readonly refresh: RefreshCoordinator,
    private readonly metrics: MetricsService,
  ) {}

  @Post(":id/sync")
  @ApiOperation({
    summary:
      "Sync one station's Deye connection now and return the station as stored.",
  })
  @ApiResponse({ status: 200, type: StationSyncResponseDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "No station with that Mongo `_id`, or it has no connection.",
  })
  @ApiResponse({
    status: 502,
    type: ErrorResponseDto,
    description: "The Deye station list could not be fetched.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async syncStation(@Param("id") id: string) {
    let station;
    try {
      station = await this.sync.syncStationById(id);
    } catch (error) {
      this.metrics.stationSyncError("exception");
      throw new BadGatewayException({
        message: `Station sync failed: ${(error as Error).message}`,
        error: "Bad Gateway",
        statusCode: 502,
      });
    }
    if (station === null) {
      throw new NotFoundException({
        message: `Station ${id} not found or has no Deye connection`,
        error: "Not Found",
        statusCode: 404,
      });
    }

    // A station change alters the dashboard snapshot; rebuild it exactly as
    // the legacy inline `refresh_and_publish()` did. Fire-and-forget: a
    // failed rebuild must not fail the sync the caller asked for.
    await this.refreshDashboard();
    return station;
  }

  private async refreshDashboard(): Promise<void> {
    this.metrics.refreshNotification(STATION_CHANGE_REASON);
    try {
      const result = await this.refresh.request(
        STATION_CHANGE_REASON,
        "processing-station-sync-on-demand",
      );
      if (result.published) {
        this.metrics.setRefreshAcknowledgement(
          result.version,
          Date.now() / 1000,
        );
      } else if (result.reason === "no-lease") {
        // A standby replica is not an error.
      } else {
        this.metrics.refreshNotificationError(STATION_CHANGE_REASON);
      }
    } catch (error) {
      this.metrics.refreshNotificationError(STATION_CHANGE_REASON);
      this.logger.warn(
        `On-demand station sync dashboard refresh failed: ${(error as Error).message}`,
      );
    }
  }
}
