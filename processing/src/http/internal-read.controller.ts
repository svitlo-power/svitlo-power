import { Controller, Get, Param } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { BotsRepository } from "../database/repositories/bots.repository.js";
import { ChatsRepository } from "../database/repositories/chats.repository.js";
import { ExtDevicesRepository } from "../database/repositories/ext-devices.repository.js";
import { LoginHistoryRepository } from "../database/repositories/login-history.repository.js";
import { MessagesRepository } from "../database/repositories/messages.repository.js";
import { PushTopicsRepository } from "../database/repositories/push-topics.repository.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import { UsersRepository } from "../database/repositories/users.repository.js";
import {
  AllowedChatResponseDto,
  BotResponseDto,
  ChatRequestResponseDto,
  ErrorResponseDto,
  ExtDeviceResponseDto,
  LoginHistoryResponseDto,
  MessageResponseDto,
  PushTopicResponseDto,
  StationConnectionResponseDto,
  UserResponseDto,
} from "./internal-api.dto.js";

/**
 * Read surface of the Phase 6 internal API.
 *
 * Every route here is a **read** backed by a Phase 6.0 repository. The
 * mutation routes and the remaining reads arrive with 6.2a/6.2b, so they are
 * documented in `processing/contracts/processing-api.v1.openapi.json` as the
 * target surface but not served yet — publishing an unimplemented route as if
 * it worked would be worse than omitting it.
 *
 * The routes the legacy back-end serves unpaginated (bots, messages, allowed
 * chats, chat requests, ext-devices, users) are unpaginated here too, so the
 * admin UI cannot observe a behaviour change. Only `ext-data` was paginated in
 * the legacy service, and it arrives with 6.2a.
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1")
export class InternalReadController {
  constructor(
    private readonly bots: BotsRepository,
    private readonly chats: ChatsRepository,
    private readonly extDevices: ExtDevicesRepository,
    private readonly loginHistory: LoginHistoryRepository,
    private readonly messages: MessagesRepository,
    private readonly pushTopics: PushTopicsRepository,
    private readonly stationConnections: StationConnectionsRepository,
    private readonly users: UsersRepository,
  ) {}

  @Get("bots")
  @ApiOperation({ summary: "List bots. Not paginated." })
  @ApiResponse({ status: 200, type: [BotResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async listBots() {
    return this.bots.getBots(true);
  }

  @Get("bots/:id")
  @ApiOperation({ summary: "Single bot, or `null` when absent." })
  @ApiResponse({ status: 200, type: BotResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async getBot(@Param("id") id: string) {
    return this.bots.getBot(id);
  }

  @Get("allowed-chats")
  @ApiOperation({ summary: "List allowed chats. Not paginated." })
  @ApiResponse({ status: 200, type: [AllowedChatResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async listAllowedChats() {
    return this.chats.getAllowedChats();
  }

  @Get("chat-requests")
  @ApiOperation({ summary: "List pending chat requests. Not paginated." })
  @ApiResponse({ status: 200, type: [ChatRequestResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async listChatRequests() {
    return this.chats.getChatRequests();
  }

  @Get("messages")
  @ApiOperation({ summary: "List messages. Not paginated." })
  @ApiResponse({ status: 200, type: [MessageResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async listMessages() {
    return this.messages.getMessages(true);
  }

  @Get("messages/:id")
  @ApiOperation({ summary: "Single message, or `null` when absent." })
  @ApiResponse({ status: 200, type: MessageResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async getMessage(@Param("id") id: string) {
    return this.messages.getMessage(id);
  }

  @Get("ext-devices")
  @ApiOperation({ summary: "List reporting devices. Not paginated." })
  @ApiResponse({ status: 200, type: [ExtDeviceResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async listExtDevices() {
    return this.extDevices.getAllDevices();
  }

  @Get("users")
  @ApiOperation({ summary: "List domain users. Not paginated." })
  @ApiResponse({ status: 200, type: [UserResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async listUsers() {
    return this.users.getUsers(true);
  }

  @Get("users/:id")
  @ApiOperation({ summary: "Single domain user, or `null` when absent." })
  @ApiResponse({ status: 200, type: UserResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async getUser(@Param("id") id: string) {
    return this.users.getUserById(id);
  }

  @Get("users/:id/login-history")
  @ApiOperation({ summary: "Login history for a user, newest first." })
  @ApiResponse({ status: 200, type: [LoginHistoryResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async getLoginHistory(@Param("id") id: string) {
    return this.loginHistory.getLoginHistory(id);
  }

  @Get("push-topics")
  @ApiOperation({ summary: "List push topics by `order`." })
  @ApiResponse({ status: 200, type: [PushTopicResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async listPushTopics() {
    return this.pushTopics.getAllTopics();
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
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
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
      "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processor fails closed.",
  })
  async getStationConnection(@Param("id") id: string) {
    return this.stationConnections.getConnection(id);
  }
}
