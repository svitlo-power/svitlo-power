import { Controller, Get, Param } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { LoginHistoryRepository } from "../database/repositories/login-history.repository.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import {
  ErrorResponseDto,
  LoginHistoryResponseDto,
  StationConnectionResponseDto,
} from "./internal-api.dto.js";

/**
 * Read surface of the Phase 6 internal API that has no admin-UI enrichment.
 *
 * The admin-facing reads (buildings, stations, users, bots, chats, messages,
 * ext-data, ext-devices, push topics, outage-schedule lookups and power logs)
 * live in {@link AdminReadController} since Phase 6.2a (#217): they mirror the
 * legacy admin responses, including Telegram-resolved names, so the back-end
 * proxy can forward them unchanged. Login history and Deye station
 * connections have no legacy admin list route to mirror, so they stay here
 * in their plain repository shape.
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1")
export class InternalReadController {
  constructor(
    private readonly loginHistory: LoginHistoryRepository,
    private readonly stationConnections: StationConnectionsRepository,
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
    return this.loginHistory.getLoginHistory(id);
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
