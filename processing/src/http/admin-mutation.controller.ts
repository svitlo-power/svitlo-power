import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { AdminMutationService } from "./admin-mutation.service.js";
import {
  CreateAllowedChatRequestDto,
  CreateBotRequestDto,
  CreateMessageRequestDto,
  CreateStationConnectionRequestDto,
  CreateUserRequestDto,
  CreateUserResponseDto,
  ExtDataCreateRequestDto,
  ExtDataCreateResponseDto,
  MutationResultDto,
  PatchChatRequestDto,
  PushTopicStateRequestDto,
  ReporterTokenResponseDto,
  SaveBuildingRequestDto,
  SaveDashboardConfigRequestDto,
  SaveMessageStateRequestDto,
  SaveStationRequestDto,
  SettingBulkUpdateRequestDto,
  SettingUpdateRequestDto,
  UpdateBotRequestDto,
  UpdateMessageRequestDto,
  UpdateStationConnectionRequestDto,
  UpdateUserRequestDto,
} from "./admin-mutation.dto.js";
import { AuditContextParam, type AuditContext } from "./audit-context.js";
import { ErrorResponseDto } from "./internal-api.dto.js";
import { SettingResponseDto } from "./admin-read.dto.js";
import { DashboardConfigResponseDto } from "./admin-read.dto.js";

const UNAUTHORIZED_DESCRIPTION =
  "Missing, wrong, or unconfigured `INTERNAL_API_TOKEN`. The Processing fails closed.";

/**
 * Phase 6.2b admin mutation surface (#218).
 *
 * Every route is a write owned by the Processing: it applies the mutation,
 * appends the audit row(s), and only then acknowledges. The back-end keeps
 * the legacy JWT check and forwards the acting admin's `sub` in `X-Actor-Sub`;
 * OIDC requests derive the actor from the validated delegated token. The
 * back-end owns the SSE side-effects after a successful call; the snapshot
 * rebuild is in-process here since Phase 6.2c (#225).
 *
 * Verbs mirror the issue table exactly (bots and messages use PUT, not
 * PATCH). Unknown ids answer 404 here; the back-end proxy passes the status
 * and detail through unchanged.
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1")
export class AdminMutationController {
  // `:id` params are intentionally not pipe-validated: malformed ids are
  // answered 404 (the repositories' isObjectId guards return null/false
  // before any Mongo hit), matching the clean-error policy that unknown
  // and malformed ids are indistinguishable to callers. `:key` params
  // (settings, push-topics) accept any string by design.
  constructor(private readonly mutations: AdminMutationService) {}

  // -- Buildings -----------------------------------------------------------

  @Post("buildings")
  @ApiOperation({ summary: "Create a building." })
  @ApiResponse({ status: 201, type: MutationResultDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async createBuilding(
    @Body() body: SaveBuildingRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.createBuilding(context, body);
  }

  @Patch("buildings/:id")
  @ApiOperation({ summary: "Replace a building's editable fields." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Building not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateBuilding(
    @Param("id") id: string,
    @Body() body: SaveBuildingRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.updateBuilding(context, id, body);
  }

  @Delete("buildings/:id")
  @ApiOperation({
    summary: "Delete a building and renumber the remaining `order` values.",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Building not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteBuilding(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteBuilding(context, id);
  }

  // -- Stations ------------------------------------------------------------

  @Patch("stations/:id")
  @ApiOperation({
    summary:
      "Edit a station's admin fields (enabled, order, battery capacity, alias, SOC overrides).",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Station not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateStation(
    @Param("id") id: string,
    @Body() body: SaveStationRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.updateStation(context, id, body);
  }

  // -- Settings ------------------------------------------------------------

  @Put("settings/:key")
  @ApiOperation({ summary: "Set one setting's value." })
  @ApiResponse({ status: 200, type: SettingResponseDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Setting not found.",
  })
  @ApiResponse({
    status: 409,
    type: ErrorResponseDto,
    description: "Setting is read-only.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateSetting(
    @Param("key") key: string,
    @Body() body: SettingUpdateRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.updateSetting(context, key, body.value);
  }

  @Post("settings/bulk")
  @HttpCode(200)
  @ApiOperation({
    summary: "Set several settings at once; one audit row per updated key.",
  })
  @ApiResponse({
    status: 200,
    schema: {
      type: "object",
      additionalProperties: { type: "boolean" },
      description: "Per-key success map, as the legacy route returns.",
    },
  })
  @ApiResponse({
    status: 409,
    type: ErrorResponseDto,
    description: "A setting in the batch is read-only.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async bulkUpdateSettings(
    @Body() body: SettingBulkUpdateRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.bulkUpdateSettings(context, body.updates);
  }

  // -- Dashboard config ------------------------------------------------------

  @Put("dashboard-config")
  @ApiOperation({
    summary:
      "Save the dashboard config (title + outage schedule) into the backing settings.",
  })
  @ApiResponse({ status: 200, type: DashboardConfigResponseDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateDashboardConfig(
    @Body() body: SaveDashboardConfigRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.updateDashboardConfig(context, body);
  }

  // -- Bots ------------------------------------------------------------------

  @Post("bots")
  @ApiOperation({
    summary: "Create a bot and (un)register its Telegram webhook.",
  })
  @ApiResponse({ status: 201, type: MutationResultDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async createBot(
    @Body() body: CreateBotRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.createBot(context, body);
  }

  @Put("bots/:id")
  @ApiOperation({
    summary: "Update a bot and (un)register its Telegram webhook.",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Bot not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateBot(
    @Param("id") id: string,
    @Body() body: UpdateBotRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.updateBot(context, id, body);
  }

  @Delete("bots/:id")
  @ApiOperation({
    summary: "Delete a bot and unregister its Telegram webhook.",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Bot not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteBot(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteBot(context, id);
  }

  // -- Users -----------------------------------------------------------------

  @Post("users")
  @ApiOperation({
    summary:
      "Create a domain user. Non-reporters get a password-reset token in the response.",
  })
  @ApiResponse({ status: 201, type: CreateUserResponseDto })
  @ApiResponse({
    status: 409,
    type: ErrorResponseDto,
    description: "A user with that name already exists.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async createUser(
    @Body() body: CreateUserRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.createUser(context, body);
  }

  @Put("users/:id")
  @ApiOperation({ summary: "Update a domain user's name/flags/report mode." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "User not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateUser(
    @Param("id") id: string,
    @Body() body: UpdateUserRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.updateUser(context, id, body);
  }

  @Delete("users/:id")
  @ApiOperation({ summary: "Delete a domain user." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "User not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteUser(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteUser(context, id);
  }

  @Post("users/:id/reporter-token")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Generate and store a reporter token (JWT for reporters, API key otherwise).",
  })
  @ApiResponse({ status: 200, type: ReporterTokenResponseDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "User not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async createReporterToken(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.createReporterToken(context, id);
  }

  @Delete("users/:id/reporter-token")
  @ApiOperation({ summary: "Clear a user's stored reporter token." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "User not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteReporterToken(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteReporterToken(context, id);
  }

  // -- Allowed chats and chat requests ---------------------------------------

  @Post("allowed-chats")
  @ApiOperation({
    summary: "Allow a chat on a bot directly (no pending request).",
  })
  @ApiResponse({ status: 201, type: MutationResultDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async createAllowedChat(
    @Body() body: CreateAllowedChatRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.createAllowedChat(context, body);
  }

  @Delete("allowed-chats/:id")
  @ApiOperation({
    summary:
      "Disallow a chat: delete the allowed row and recreate a pending request, as the legacy disallow does.",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Allowed chat not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteAllowedChat(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteAllowedChat(context, id);
  }

  @Patch("chat-requests/:id")
  @ApiOperation({
    summary:
      "`approved` moves the request into allowed chats; `rejected` drops it.",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Chat request not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async patchChatRequest(
    @Param("id") id: string,
    @Body() body: PatchChatRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.patchChatRequest(context, id, body.state);
  }

  @Delete("chat-requests/:id")
  @ApiOperation({ summary: "Reject (drop) a pending chat request." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Chat request not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteChatRequest(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteChatRequest(context, id);
  }

  // -- Messages --------------------------------------------------------------

  @Post("messages")
  @ApiOperation({
    summary:
      "Create a message; `migrated` is recomputed from an error-free Processing preview.",
  })
  @ApiResponse({ status: 201, type: MutationResultDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async createMessage(
    @Body() body: CreateMessageRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.createMessage(context, body);
  }

  @Put("messages/:id")
  @ApiOperation({
    summary:
      "Replace a message; `migrated` is recomputed from an error-free Processing preview.",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Message not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateMessage(
    @Param("id") id: string,
    @Body() body: UpdateMessageRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.updateMessage(context, id, body);
  }

  @Delete("messages/:id")
  @ApiOperation({ summary: "Delete a message." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Message not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteMessage(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteMessage(context, id);
  }

  @Patch("messages/:id/state")
  @ApiOperation({ summary: "Enable or disable a message." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Message not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async saveMessageState(
    @Param("id") id: string,
    @Body() body: SaveMessageStateRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.saveMessageState(context, id, body.enabled);
  }

  // -- Push topics -------------------------------------------------------------

  @Patch("push-topics/:key")
  @ApiOperation({ summary: "Enable or disable a push topic." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Topic not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async setPushTopicState(
    @Param("key") key: string,
    @Body() body: PushTopicStateRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.setPushTopicState(context, key, body.enabled);
  }

  // -- Ext data ----------------------------------------------------------------

  @Post("ext-data")
  @ApiOperation({
    summary:
      "Record one reporter observation (admin create; the grid-reporter contract stays on the back-end).",
  })
  @ApiResponse({ status: 201, type: ExtDataCreateResponseDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "User not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async createExtData(
    @Body() body: ExtDataCreateRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.createExtData(context, body);
  }

  @Delete("ext-data/:id")
  @ApiOperation({ summary: "Delete one reporter observation." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Ext-data record not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteExtData(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteExtData(context, id);
  }

  // -- Station connections -----------------------------------------------------

  @Post("station-connections")
  @ApiOperation({
    summary: "Create a Deye connection (secrets stored encrypted).",
  })
  @ApiResponse({ status: 201, type: MutationResultDto })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async createStationConnection(
    @Body() body: CreateStationConnectionRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.createStationConnection(context, body);
  }

  @Put("station-connections/:id")
  @ApiOperation({
    summary:
      "Update a Deye connection; empty/absent secrets keep the stored values.",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Connection not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async updateStationConnection(
    @Param("id") id: string,
    @Body() body: UpdateStationConnectionRequestDto,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.updateStationConnection(context, id, body);
  }

  @Delete("station-connections/:id")
  @ApiOperation({
    summary: "Delete a Deye connection that no station uses.",
  })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Connection not found.",
  })
  @ApiResponse({
    status: 409,
    type: ErrorResponseDto,
    description: "Connection is still used by stations.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deleteStationConnection(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deleteStationConnection(context, id);
  }

  // -- Push devices (admin) ----------------------------------------------------

  @Delete("push-devices/:id")
  @ApiOperation({ summary: "Delete a registered push device by id." })
  @ApiResponse({ status: 200, type: MutationResultDto })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: "Device not found.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description: UNAUTHORIZED_DESCRIPTION,
  })
  async deletePushDevice(
    @Param("id") id: string,
    @AuditContextParam() context: AuditContext,
  ) {
    return this.mutations.deletePushDevice(context, id);
  }
}
