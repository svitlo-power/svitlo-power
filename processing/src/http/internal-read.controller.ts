import {
  Controller,
  Get,
  Inject,
  Optional,
  Param,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { ConfigType } from "@nestjs/config";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { LoginHistoryRepository } from "../database/repositories/login-history.repository.js";
import { processingConfig } from "../config/processing.config.js";
import { IdentityService } from "../identity/identity.service.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import {
  ErrorResponseDto,
  LoginHistoryResponseDto,
  StationConnectionResponseDto,
} from "./internal-api.dto.js";
import { formatPythonIso } from "./legacy-time.js";

/**
 * Read surface of the Phase 6 internal API that has no admin-UI enrichment.
 *
 * The admin-facing reads (buildings, stations, users, bots, chats, messages,
 * ext-data, ext-devices, push topics, outage-schedule lookups and power logs)
 * live in {@link AdminReadController} since Phase 6.2a (#217): they mirror the
 * legacy admin responses, including Telegram-resolved names, so the back-end
 * proxy can forward them unchanged. Login history and Deye station
 * connections stay here in their plain repository shape (the back-end
 * proxies both since the #217 follow-up; the route response models strip
 * the extra fields).
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1")
export class InternalReadController {
  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly loginHistory: LoginHistoryRepository,
    private readonly stationConnections: StationConnectionsRepository,
    @Optional() private readonly identity?: IdentityService,
  ) {}

  @Get("users/:id/login-history")
  @ApiOperation({ summary: "Login history for a user, newest first." })
  @ApiResponse({ status: 200, type: [LoginHistoryResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processing fails closed.",
  })
  async getLoginHistory(@Param("id") id: string) {
    if (this.config.loginHistoryViaIdentity) {
      if (!this.identity) {
        throw new ServiceUnavailableException(
          "Identity client is not available",
        );
      }
      const records = await this.identity.get<
        Array<{
          id: string;
          userId: string;
          loginTime: string;
          ipAddress: string | null;
        }>
      >(`/internal/v1/users/${encodeURIComponent(id)}/login-history`);
      return records.map((record) => ({
        ...record,
        loginTime: formatPythonIso(new Date(record.loginTime), false),
      }));
    }

    const records = await this.loginHistory.getLoginHistory(id);
    // The legacy admin payload serializes `loginTime` as a naive
    // `datetime.isoformat()`; match it so the proxy is byte-identical.
    return records.map((record) => ({
      ...record,
      loginTime: formatPythonIso(record.loginTime, false),
    }));
  }

  @Get("station-connections")
  @ApiOperation({
    summary:
      "List Deye connections. `appSecret` and `password` are Fernet ciphertext.",
  })
  @ApiResponse({ status: 200, type: [StationConnectionResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processing fails closed.",
  })
  async listStationConnections() {
    return this.stationConnections.getConnections();
  }

  @Get("station-connections/:id")
  @ApiOperation({ summary: "Single Deye connection, or `null` when absent." })
  @ApiResponse({ status: 200, type: StationConnectionResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processing fails closed.",
  })
  async getStationConnection(@Param("id") id: string) {
    return this.stationConnections.getConnection(id);
  }
}
