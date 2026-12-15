import {
  BadGatewayException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { YasnoValidationError } from "@svitlo-power/shared-typescript";
import { AdminReadService } from "./admin-read.service.js";
import {
  AllowedChatAdminResponseDto,
  BotAdminResponseDto,
  BuildingResponseDto,
  BuildingSummaryResponseDto,
  BuildingWithSummaryResponseDto,
  BuildingsSummaryRequestDto,
  ChatRequestAdminResponseDto,
  DashboardConfigResponseDto,
  ExtDataPageResponseDto,
  ExtDataQueryDto,
  ExtDataResponseDto,
  GridPowerReportRequestDto,
  ExtDeviceAdminResponseDto,
  ExtDevicePingRequestDto,
  GetChannelRequestDto,
  GetChannelResponseDto,
  IncomingChatMessageRequestDto,
  LookupValueDto,
  MessageAdminResponseDto,
  MessageListAdminResponseDto,
  PowerLogsRequestDto,
  PowerLogsResponseDto,
  PushDeviceAdminResponseDto,
  PushTopicAdminResponseDto,
  PushTopicPublicResponseDto,
  SettingResponseDto,
  SettingsGroupedResponseDto,
  StationAdminResponseDto,
  StationDetailsResponseDto,
  StationsDataQueryDto,
  StationsDataSeriesDto,
  UnitScheduleDto,
  UserAdminResponseDto,
  VisitAddRequestDto,
  VisitStatsResponseDto,
  YasnoProviderDto,
  YasnoRegionDto,
} from "./admin-read.dto.js";
import { ErrorResponseDto } from "./internal-api.dto.js";

const UNAUTHORIZED_DESCRIPTION =
  "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processing fails closed.";

/**
 * Phase 6.2a admin read surface (#217).
 *
 * Every route is a read backed by a Phase 6.0 repository (plus the Yasno
 * lookups, which proxy the live Yasno API exactly as the legacy service
 * does). The back-end keeps the admin JWT check and forwards here when the
 * per-resource flag is on; the payloads mirror the legacy admin responses,
 * including Telegram-resolved names, so the admin UI cannot observe the
 * cutover.
 *
 * Single-item routes answer `null` with `200` when the record is absent,
 * matching the existing internal read surface (`GET /bots/{id}` and
 * friends). The back-end proxy translates that to the legacy `404` where
 * the legacy route had one.
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1")
export class AdminReadController {
  constructor(private readonly adminReads: AdminReadService) {}

  // -- Buildings -----------------------------------------------------------

  @Get("buildings")
  @ApiOperation({ summary: "List buildings for the admin UI. Not paginated." })
  @ApiResponse({ status: 200, type: [BuildingResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listBuildings(@Query("all") all?: string) {
    return this.adminReads.listBuildings(all === "true");
  }

  // Declared before `buildings/:id` so `with-summary` is not captured as an id.
  @Get("buildings/with-summary")
  @ApiOperation({
    summary:
      "All buildings with their live summaries. Computed from reporter states and the latest station measurements.",
  })
  @ApiResponse({ status: 200, type: [BuildingWithSummaryResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getBuildingsWithSummary() {
    return this.adminReads.getBuildingsWithSummary();
  }

  @Get("buildings/:id")
  @ApiOperation({
    summary: "Single building for editing, or `null` when absent.",
  })
  @ApiResponse({ status: 200, type: BuildingResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getBuilding(@Param("id") id: string) {
    return this.adminReads.getBuilding(id);
  }

  @Post("buildings/:id/power-logs")
  @ApiOperation({
    summary:
      "Power logs for a building over a date range. Cannot be served from a finite snapshot.",
  })
  @ApiResponse({ status: 200, type: PowerLogsResponseDto })
  @ApiResponse({
    status: 400,
    type: ErrorResponseDto,
    description: "`startDate` must be before `endDate`, or a date is invalid.",
  })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Building not found, or it has no reporter users.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getPowerLogs(
    @Param("id") id: string,
    @Body() body: PowerLogsRequestDto,
  ) {
    const start = parsePowerLogDate(body.startDate);
    const end = parsePowerLogDate(body.endDate);
    if (start >= end) {
      throw new HttpException(
        {
          message: "startDate must be before endDate",
          error: "Bad Request",
          statusCode: 400,
        },
        400,
      );
    }
    const result = await this.adminReads.getPowerLogs(id, start, end);
    if (result === null) {
      throw new NotFoundException({
        message: "Building not found or no power logs available",
        error: "Not Found",
        statusCode: 404,
      });
    }
    return result;
  }

  // -- Building summaries --------------------------------------------------

  @Post("buildings/summary")
  @ApiOperation({
    summary:
      "Live per-building summaries for the given building ids. Computed from reporter states and the latest station measurements.",
  })
  @ApiResponse({ status: 200, type: [BuildingSummaryResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getBuildingsSummary(@Body() body: BuildingsSummaryRequestDto) {
    return this.adminReads.getBuildingsSummary(body.buildingIds);
  }

  // -- Stations ------------------------------------------------------------

  @Get("stations")
  @ApiOperation({ summary: "List stations for the admin UI. Not paginated." })
  @ApiResponse({ status: 200, type: [StationAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listStations() {
    return this.adminReads.listStations();
  }

  @Get("stations/:id")
  @ApiOperation({ summary: "Single station, or `null` when absent." })
  @ApiResponse({ status: 200, type: StationAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getStation(@Param("id") id: string) {
    return this.adminReads.getStation(id);
  }

  // -- Stations data -------------------------------------------------------

  @Post("stations-data/query")
  @ApiOperation({
    summary:
      "Downsampled measurement series for every station. Exactly one of `lastSeconds` or a `startDate`/`endDate` range.",
  })
  @ApiResponse({ status: 200, type: [StationsDataSeriesDto] })
  @ApiResponse({
    status: 400,
    type: ErrorResponseDto,
    description: "Both or neither of the window forms were supplied.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async queryStationsData(@Body() body: StationsDataQueryDto) {
    // Mirrors the legacy `StationsDataRequest.validate_time_range`.
    const hasLastSeconds = body.lastSeconds !== undefined;
    const hasStart = body.startDate !== undefined;
    const hasEnd = body.endDate !== undefined;
    const hasRange = hasStart || hasEnd;
    if (hasLastSeconds && hasRange) {
      throw badRequest(
        "Provide either lastSeconds OR startDate + endDate, not both",
      );
    }
    if (hasRange) {
      if (!hasStart || !hasEnd) {
        throw badRequest(
          "Both startDate and endDate must be provided together",
        );
      }
      const start = parseStationsDataDate(body.startDate as string);
      const end = parseStationsDataDate(body.endDate as string);
      if (start >= end) {
        throw badRequest("startDate must be earlier than endDate");
      }
    }
    if (!hasLastSeconds && !hasRange) {
      throw badRequest(
        "You must provide either lastSeconds OR startDate + endDate",
      );
    }
    return this.adminReads.getStationsData(body);
  }

  @Get("stations-data/:id")
  @ApiOperation({
    summary:
      "One station's header plus its full measurement records since `now - lastSeconds`. `null` when absent.",
  })
  @ApiResponse({ status: 200, type: StationDetailsResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getStationDetails(
    @Param("id") id: string,
    @Query("lastSeconds", new ParseIntPipe({ optional: true }))
    lastSeconds?: number,
  ) {
    return this.adminReads.getStationDetails(id, lastSeconds ?? 86400);
  }

  // -- Lookups -------------------------------------------------------------

  @Get("lookups/:name")
  @ApiOperation({
    summary:
      "`{value, text}` pairs for an admin dropdown (`building`, `message`, `station`, `user`, `reporter_user`). Empty for unknown names.",
  })
  @ApiResponse({ status: 200, type: [LookupValueDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getLookupValues(@Param("name") name: string) {
    return this.adminReads.getLookupValues(name);
  }

  // -- Push devices --------------------------------------------------------

  @Get("push-devices")
  @ApiOperation({
    summary: "All registered push devices for the admin UI. Not paginated.",
  })
  @ApiResponse({ status: 200, type: [PushDeviceAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listPushDevices() {
    return this.adminReads.listPushDevices();
  }

  // -- Visits --------------------------------------------------------------

  @Get("visits/stats")
  @ApiOperation({ summary: "Today's visit counters." })
  @ApiResponse({ status: 200, type: VisitStatsResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getVisitStats() {
    return this.adminReads.getVisitStats();
  }

  @Post("visits/add")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Increment the total or daily visit counter (public write; the back-end keeps the `visits_updated` broadcast).",
  })
  @ApiResponse({ status: 200, schema: { example: { success: true } } })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async addVisit(@Body() body: VisitAddRequestDto) {
    return this.adminReads.addVisit(body);
  }

  // -- Users by name -------------------------------------------------------

  @Get("users/by-name/:name")
  @ApiOperation({
    summary: "Active user by name, or `null` when absent.",
  })
  @ApiResponse({ status: 200, type: UserAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getUserByName(@Param("name") name: string) {
    return this.adminReads.getUserByName(name);
  }

  // -- Outage schedules (Yasno lookups) ------------------------------------

  @Get("outage-schedules/regions")
  @ApiOperation({ summary: "Yasno regions with their providers. Live fetch." })
  @ApiResponse({ status: 200, type: [YasnoRegionDto] })
  @ApiResponse({
    status: 502,
    type: ErrorResponseDto,
    description:
      "Yasno could not be reached or returned an unexpected payload.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listRegions() {
    try {
      return await this.adminReads.listRegions();
    } catch (error) {
      throw yasnoError(error, "Unable to fetch YASNO regions");
    }
  }

  @Get("outage-schedules/providers/:region")
  @ApiOperation({ summary: "Yasno providers for a region. Live fetch." })
  @ApiResponse({ status: 200, type: [YasnoProviderDto] })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Unknown Yasno region.",
  })
  @ApiResponse({
    status: 502,
    type: ErrorResponseDto,
    description:
      "Yasno could not be reached or returned an unexpected payload.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listProviders(@Param("region") region: string) {
    try {
      return await this.adminReads.listProviders(region);
    } catch (error) {
      if ((error as Error).message.startsWith("Unknown YASNO region")) {
        throw new NotFoundException({
          message: (error as Error).message,
          error: "Not Found",
          statusCode: 404,
        });
      }
      throw yasnoError(error, "Unable to fetch YASNO providers");
    }
  }

  @Get("outage-schedules/queues/:regionId/:dsoId")
  @ApiOperation({
    summary: "Yasno queue names for a region and provider. Live fetch.",
  })
  @ApiResponse({ status: 200, type: [String] })
  @ApiResponse({
    status: 502,
    type: ErrorResponseDto,
    description:
      "Yasno could not be reached or returned an unexpected payload.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listQueues(
    @Param("regionId", ParseIntPipe) regionId: number,
    @Param("dsoId", ParseIntPipe) dsoId: number,
  ) {
    try {
      return await this.adminReads.listQueues(regionId, dsoId);
    } catch (error) {
      throw yasnoError(error, "Unable to fetch YASNO queues");
    }
  }

  @Get("outage-schedules/schedule/:queue")
  @ApiOperation({
    summary: "Cached outage schedule for a queue, from the Redis hash.",
  })
  @ApiResponse({ status: 200, type: UnitScheduleDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "No schedule cached for the queue.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getSchedule(@Param("queue") queue: string) {
    const schedule = await this.adminReads.getSchedule(queue);
    if (schedule === null) {
      throw new NotFoundException({
        message: `No schedule found for queue ${queue}`,
        error: "Not Found",
        statusCode: 404,
      });
    }
    return schedule;
  }

  // -- Users ---------------------------------------------------------------

  @Get("users")
  @ApiOperation({
    summary: "List domain users for the admin UI. Not paginated.",
  })
  @ApiResponse({ status: 200, type: [UserAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listUsers() {
    return this.adminReads.listUsers();
  }

  @Get("users/:id")
  @ApiOperation({ summary: "Single domain user, or `null` when absent." })
  @ApiResponse({ status: 200, type: UserAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getUser(@Param("id") id: string) {
    return this.adminReads.getUser(id);
  }

  // -- Bots ----------------------------------------------------------------

  @Get("bots")
  @ApiOperation({
    summary: "List bots with Telegram-resolved names. Not paginated.",
  })
  @ApiResponse({ status: 200, type: [BotAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listBots() {
    return this.adminReads.listBots();
  }

  @Get("bots/:id")
  @ApiOperation({
    summary: "Single bot with its Telegram name, or `null` when absent.",
  })
  @ApiResponse({ status: 200, type: BotAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getBot(@Param("id") id: string) {
    return this.adminReads.getBot(id);
  }

  // -- Chats ---------------------------------------------------------------

  @Get("allowed-chats")
  @ApiOperation({
    summary: "List allowed chats with Telegram-resolved names. Not paginated.",
  })
  @ApiResponse({ status: 200, type: [AllowedChatAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listAllowedChats() {
    return this.adminReads.listAllowedChats();
  }

  @Get("allowed-chats/:id")
  @ApiOperation({ summary: "Single allowed chat, or `null` when absent." })
  @ApiResponse({ status: 200, type: AllowedChatAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getAllowedChat(@Param("id") id: string) {
    return this.adminReads.getAllowedChat(id);
  }

  @Get("chat-requests")
  @ApiOperation({
    summary:
      "List pending chat requests with Telegram-resolved names. Not paginated.",
  })
  @ApiResponse({ status: 200, type: [ChatRequestAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listChatRequests() {
    return this.adminReads.listChatRequests();
  }

  @Get("chat-requests/:id")
  @ApiOperation({ summary: "Single chat request, or `null` when absent." })
  @ApiResponse({ status: 200, type: ChatRequestAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getChatRequest(@Param("id") id: string) {
    return this.adminReads.getChatRequest(id);
  }

  @Get("chats/:id")
  @ApiOperation({
    summary:
      "Single chat by id: an allowed chat when one matches, otherwise a pending request, otherwise `null`.",
  })
  @ApiResponse({ status: 200, type: AllowedChatAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getChat(@Param("id") id: string) {
    const allowed = await this.adminReads.getAllowedChat(id);
    if (allowed !== null) return allowed;
    return this.adminReads.getChatRequest(id);
  }

  @Post("chats/incoming")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Incoming Telegram chat message: `ignored` (hook disabled), `allowed` (the back-end pongs), or `requested` (a chat request was recorded).",
  })
  @ApiResponse({
    status: 200,
    schema: { example: { outcome: "requested" } },
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async handleIncomingChatMessage(@Body() body: IncomingChatMessageRequestDto) {
    return this.adminReads.handleIncomingChatMessage(body);
  }

  // -- Messages ------------------------------------------------------------

  @Get("messages")
  @ApiOperation({
    summary: "List messages with Telegram-resolved names. Not paginated.",
  })
  @ApiResponse({ status: 200, type: [MessageListAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listMessages() {
    return this.adminReads.listMessages();
  }

  @Get("messages/:id")
  @ApiOperation({
    summary: "Single message for editing, or `null` when absent.",
  })
  @ApiResponse({ status: 200, type: MessageAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getMessage(@Param("id") id: string) {
    return this.adminReads.getMessage(id);
  }

  @Post("messages/get-channel")
  @ApiOperation({
    summary:
      "Resolve a Telegram channel's title for the message editor. Live `getChat` call; falls back to the legacy placeholder on any failure.",
  })
  @ApiResponse({ status: 200, type: GetChannelResponseDto })
  @ApiResponse({
    status: 400,
    type: ErrorResponseDto,
    description: "`channelId` and `botId` should be specified.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getChannel(@Body() body: GetChannelRequestDto) {
    if (!body.channelId || !body.botId) {
      throw badRequest("channelId and botId should be specified");
    }
    const channelName = await this.adminReads.getChannelName(
      body.channelId,
      body.botId,
    );
    return { channelName };
  }

  @Patch("messages/:id/last-sent")
  @ApiOperation({
    summary:
      "Stamp `last_sent_time` after a successful delivery (system write, no audit row).",
  })
  @ApiResponse({ status: 200, schema: { example: { success: true } } })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async stampMessageLastSent(@Param("id") id: string) {
    return this.adminReads.stampMessageLastSent(id);
  }

  // -- Ext data ------------------------------------------------------------

  @Post("ext-data/query")
  @ApiOperation({
    summary:
      "Paginated, sortable, filterable ext-data query. Zero-based paging.",
  })
  @ApiResponse({ status: 200, type: ExtDataPageResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async queryExtData(@Body() body: ExtDataQueryDto) {
    return this.adminReads.queryExtData(body);
  }

  @Get("ext-data/:id")
  @ApiOperation({ summary: "Single ext-data record, or `null` when absent." })
  @ApiResponse({ status: 200, type: ExtDataResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getExtData(@Param("id") id: string) {
    return this.adminReads.getExtData(id);
  }

  @Post("ext-data/grid-power")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Reporter grid-power report: insert an observation for the named user, or `null` when unknown. The back-end keeps the reporter JWT check and the broadcast/hint side-effects.",
  })
  @ApiResponse({
    status: 200,
    schema: { example: { id: "507f1f77bcf86cd799439011" } },
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async reportGridPower(@Body() body: GridPowerReportRequestDto) {
    return this.adminReads.reportGridPower(body.userName, body.gridState);
  }

  // -- Ext devices ---------------------------------------------------------

  @Get("ext-devices")
  @ApiOperation({
    summary: "List reporting devices with latest grid state. Not paginated.",
  })
  @ApiResponse({ status: 200, type: [ExtDeviceAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listExtDevices() {
    return this.adminReads.listExtDevices();
  }

  @Get("ext-devices/:id")
  @ApiOperation({ summary: "Single reporting device, or `null` when absent." })
  @ApiResponse({ status: 200, type: ExtDeviceAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getExtDevice(@Param("id") id: string) {
    return this.adminReads.getExtDevice(id);
  }

  @Post("ext-devices/ping")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "ESP32 device ping: upsert the device and apply the active grid-state transition. Returns `{stateChanged}` or `null` for an unknown user. The back-end keeps the reporter JWT check and the broadcasts.",
  })
  @ApiResponse({ status: 200, schema: { example: { stateChanged: true } } })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async processExtDevicePing(@Body() body: ExtDevicePingRequestDto) {
    return this.adminReads.processExtDevicePing(body);
  }

  // -- Push topics ---------------------------------------------------------

  @Get("push-topics")
  @ApiOperation({
    summary: "List push topics for the admin UI, with subscriber counts.",
  })
  @ApiResponse({ status: 200, type: [PushTopicAdminResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listPushTopics() {
    return this.adminReads.listPushTopics();
  }

  // Declared before `push-topics/:key` so `enabled` is not captured as a key.
  @Get("push-topics/enabled")
  @ApiOperation({
    summary:
      "Enabled push topics in the public shape (no subscriber counts). Serves the public topics route and the app-back-end.",
  })
  @ApiResponse({ status: 200, type: [PushTopicPublicResponseDto] })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listEnabledPushTopics() {
    return this.adminReads.listEnabledPushTopics();
  }

  @Get("push-topics/:key")
  @ApiOperation({ summary: "Single push topic by key, or `null` when absent." })
  @ApiResponse({ status: 200, type: PushTopicAdminResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getPushTopic(@Param("key") key: string) {
    return this.adminReads.getPushTopic(key);
  }

  // -- Settings ------------------------------------------------------------

  @Get("settings")
  @ApiOperation({
    summary:
      "Settings grouped by category. Optional repeated `?keys=` filter, as the legacy route accepts.",
  })
  @ApiResponse({ status: 200, type: SettingsGroupedResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async listSettings(@Query("keys") keys?: string | string[]) {
    const keyList =
      keys === undefined
        ? undefined
        : (Array.isArray(keys) ? keys : [keys]).flatMap((value) =>
            value.split(","),
          );
    return this.adminReads.listSettings(keyList);
  }

  @Get("settings/:key")
  @ApiOperation({ summary: "Single setting by key, or `null` when absent." })
  @ApiResponse({ status: 200, type: SettingResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getSetting(@Param("key") key: string) {
    return this.adminReads.getSetting(key);
  }

  // -- Dashboard config ------------------------------------------------------

  @Get("dashboard-config")
  @ApiOperation({
    summary: "Dashboard config built from settings (title + outages schedule).",
  })
  @ApiResponse({ status: 200, type: DashboardConfigResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async getDashboardConfig() {
    return this.adminReads.getDashboardConfig();
  }
}

function badRequest(message: string): HttpException {
  return new HttpException(
    { message, error: "Bad Request", statusCode: 400 },
    400,
  );
}

function parseStationsDataDate(raw: string): Date {
  const date = new Date(raw.replace("Z", "+00:00"));
  if (Number.isNaN(date.getTime())) {
    throw badRequest(`Invalid date format: ${raw}`);
  }
  return date;
}

function parsePowerLogDate(raw: string): Date {
  const date = new Date(raw.replace("Z", "+00:00"));
  if (Number.isNaN(date.getTime())) {
    throw new HttpException(
      {
        message: `Invalid date format: ${raw}`,
        error: "Bad Request",
        statusCode: 400,
      },
      400,
    );
  }
  return date;
}

function yasnoError(error: unknown, message: string): HttpException {
  const detail = (error as Error).message;
  const status = /HTTP 404/.test(detail) ? 404 : 502;
  if (error instanceof YasnoValidationError) {
    return new BadGatewayException({
      message,
      error: "Bad Gateway",
      statusCode: 502,
    });
  }
  return new HttpException(
    {
      message,
      error: status === 404 ? "Not Found" : "Bad Gateway",
      statusCode: status,
    },
    status,
  );
}
