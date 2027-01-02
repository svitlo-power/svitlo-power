import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { OBJECT_ID_PATTERN } from "@svitlo-power/shared-typescript";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import {
  FilterConfigDto,
  PagingConfigDto,
  SortingConfigDto,
} from "./internal-api.dto.js";

/**
 * Wire DTOs for the Phase 6.2a admin read surface (#217).
 *
 * These mirror the legacy admin response models field for field, so the
 * back-end proxy can return the Processing payload unchanged and the admin UI
 * cannot observe the cutover. Field names and nullability are contract.
 */

/** Mirrors `BuildingResponse` / `EditBuildingResponse` (shared dashboard API). */
export class BuildingResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  name!: Record<string, string>;
  @ApiProperty() color!: string;
  @ApiProperty({ description: "Whether a station is bound to the building." })
  hasBoundStation!: boolean;
  @ApiProperty() order!: number;
  @ApiProperty({ nullable: true, description: "Bound station id." })
  stationId!: string | null;
  @ApiProperty({ type: [String], description: "Reporter user ids." })
  reportUserIds!: string[];
  @ApiProperty() enabled!: boolean;
}

/** Mirrors the legacy `POST /api/stations/stations` item. */
export class StationAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) stationName!: string | null;
  @ApiProperty({
    nullable: true,
    type: "object",
    additionalProperties: { type: "string" },
  })
  stationAlias!: Record<string, string> | null;
  @ApiProperty({ nullable: true }) connectionStatus!: string | null;
  @ApiProperty({ nullable: true }) gridInterconnectionType!: string | null;
  @ApiProperty({ nullable: true, type: String, format: "date-time" })
  lastUpdateTime!: string | null;
  @ApiProperty() batteryCapacity!: number;
  @ApiProperty({ nullable: true }) dischargeTargetSoc!: number | null;
  @ApiProperty({ nullable: true }) chargeTargetSoc!: number | null;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() order!: number;
  @ApiProperty({ nullable: true, description: "Owning Deye connection id." })
  connectionId!: string | null;
  @ApiProperty({ nullable: true, description: "Owning Deye connection name." })
  connectionName!: string | null;
}

/** Mirrors `ExtDataItemResponse`. */
export class ExtDataResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() userId!: string;
  @ApiProperty() gridState!: boolean;
  @ApiProperty({ type: String, format: "date-time" }) receivedAt!: string;
}

/**
 * Body of `POST /internal/v1/ext-data/grid-power`. The back-end keeps the
 * reporter JWT check and forwards the token subject as `userName`.
 */
export class GridPowerReportRequestDto {
  @ApiProperty({ description: "Reporting user name (reporter JWT `sub`)." })
  @IsString()
  @MinLength(1)
  userName!: string;

  @ApiProperty({ description: "Reported grid state." })
  @IsBoolean()
  gridState!: boolean;
}

/**
 * Body of `POST /internal/v1/ext-data/query`.
 *
 * Mirrors `ExtDataListRequest` (`PageableRequest & SortableRequest &
 * FilterableRequest`). `paging` is required, exactly as in the legacy model;
 * `sorting` and `filters` are optional.
 */
export class ExtDataQueryDto {
  @ApiProperty({ type: PagingConfigDto })
  @ValidateNested()
  @Type(() => PagingConfigDto)
  paging!: PagingConfigDto;

  @ApiPropertyOptional({ type: SortingConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SortingConfigDto)
  sorting?: SortingConfigDto;

  @ApiPropertyOptional({ type: [FilterConfigDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FilterConfigDto)
  filters?: FilterConfigDto[];
}

/** Mirrors `PageableResponse<ExtDataItemResponse>`. */
export class ExtDataPageResponseDto {
  @ApiProperty({ type: [ExtDataResponseDto] }) data!: ExtDataResponseDto[];
  @ApiProperty({ type: PagingConfigDto })
  paging!: PagingConfigDto & { total: number };
}

/**
 * Body of `POST /internal/v1/ext-devices/ping`. Mirrors `DevicePingRequest`
 * plus the reporter JWT subject the back-end forwards as `userName`.
 */
export class ExtDevicePingRequestDto {
  @ApiProperty({ description: "Reporting user name (reporter JWT `sub`)." })
  @IsString()
  @MinLength(1)
  userName!: string;

  @ApiProperty() @IsString() macAddress!: string;
  @ApiProperty() @IsString() fwVersion!: string;
  @ApiProperty() @IsString() fsVersion!: string;
  @ApiProperty() @IsInt() uptime!: number;
}

/**
 * Body of `POST /internal/v1/chats/incoming`. The back-end Telegram callback
 * forwards the sender chat and bot; Processing decides the outcome.
 */
export class IncomingChatMessageRequestDto {
  @ApiProperty({ description: "Telegram chat id." })
  @IsString()
  chatId!: string;
  @ApiProperty({ description: "Bot Mongo id." })
  @Matches(OBJECT_ID_PATTERN)
  botId!: string;
}

/** Mirrors `ExtDeviceResponse` plus the Mongo `id` the issue requires. */
export class ExtDeviceAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() macAddress!: string;
  @ApiProperty() fwVersion!: string;
  @ApiProperty() fsVersion!: string;
  @ApiProperty() uptime!: number;
  @ApiProperty({ nullable: true, type: String, format: "date-time" })
  updatedAt!: string | null;
  @ApiProperty({ nullable: true, description: "Resolved owner `Link`." })
  userId!: string | null;
  @ApiProperty({
    nullable: true,
    description: "Grid state of the owner's latest observation.",
  })
  gridState!: boolean | null;
}

/** Mirrors `PushTopicAdminResponse` (includes subscriber count). */
export class PushTopicAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() key!: string;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  name!: Record<string, string>;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  description!: Record<string, string>;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() order!: number;
  @ApiProperty({ description: "Devices subscribed to this topic." })
  subscribers!: number;
}

/** Mirrors `AllowedChatResponse` with Telegram-resolved names. */
export class AllowedChatAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) chatId!: string | null;
  @ApiProperty() chatName!: string;
  @ApiProperty({ nullable: true, description: "Resolved bot `Link`." })
  botId!: string | null;
  @ApiProperty() botName!: string;
  @ApiProperty({ type: String, format: "date-time" }) approveDate!: string;
}

/** Mirrors `ChatRequestResponse` with Telegram-resolved names. */
export class ChatRequestAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) chatId!: string | null;
  @ApiProperty() chatName!: string;
  @ApiProperty({ nullable: true, description: "Resolved bot `Link`." })
  botId!: string | null;
  @ApiProperty() botName!: string;
  @ApiProperty({ type: String, format: "date-time" }) requestDate!: string;
}

/** Mirrors `BotResponse` with the Telegram-resolved bot name. */
export class BotAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) token!: string | null;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ description: "Whether the Telegram webhook is registered." })
  hookEnabled!: boolean;
}

/** Mirrors `MessageListResponseModel` with Telegram-resolved names. */
export class MessageListAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) name!: string | null;
  @ApiProperty() channelName!: string;
  @ApiProperty({ type: [String], description: "Bound station ids." })
  stations!: string[];
  @ApiProperty() botName!: string;
  @ApiProperty({ nullable: true, type: String, format: "date-time" })
  lastSentTime!: string | null;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({
    description:
      "Phase 6.1 delivery gate. The Processing delivers only `true`; the legacy sender only `false`.",
  })
  migrated!: boolean;
}

/** Mirrors `MessageEditResponseModel` with Telegram-resolved names. */
export class MessageAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) name!: string | null;
  @ApiProperty({ nullable: true }) channelId!: string | null;
  @ApiProperty() channelName!: string;
  @ApiProperty({ type: [String], description: "Bound station ids." })
  stations!: string[];
  @ApiProperty({ nullable: true, description: "Resolved bot `Link`." })
  botId!: string | null;
  @ApiProperty() botName!: string;
  @ApiProperty({ nullable: true, type: String, format: "date-time" })
  lastSentTime!: string | null;
  @ApiProperty({ nullable: true }) templateMacros!: string | null;
  @ApiProperty({ nullable: true }) messageTemplate!: string | null;
  @ApiProperty({ nullable: true }) shouldSendTemplate!: string | null;
  @ApiProperty({ nullable: true }) timeoutTemplate!: string | null;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ nullable: true }) language!: string | null;
  @ApiProperty({
    description:
      "Phase 6.1 delivery gate. The Processing delivers only `true`; the legacy sender only `false`.",
  })
  migrated!: boolean;
}

/** Mirrors `UserListResponseModel`. */
export class UserAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() isReporter!: boolean;
  @ApiProperty() isAdmin!: boolean;
  @ApiProperty({
    description:
      "Whether a reporter token is stored; the token itself is omitted from Identity reads.",
  })
  hasApiKey!: boolean;
  @ApiProperty({
    description: "Whether the stored reporter token is the legacy HS256 token.",
  })
  usesLegacyReporterToken!: boolean;
  @ApiProperty({
    nullable: true,
    description:
      "Available only on the legacy route while Identity routing is off.",
  })
  apiKey!: string | null;
  @ApiProperty({
    enum: ["ping", "event", null],
    nullable: true,
    description: "Reporting mode.",
  })
  reportMode!: "ping" | "event" | null;
}

/** Mirrors `PeriodResponse`. */
export class PowerLogPeriodDto {
  @ApiProperty({ type: String, format: "date-time" }) startTime!: string;
  @ApiProperty({ type: String, format: "date-time" }) endTime!: string;
  @ApiProperty() isAvailable!: boolean;
  @ApiProperty() durationSeconds!: number;
}

/** Mirrors `PowerLogsResponse`. */
export class PowerLogsResponseDto {
  @ApiProperty({ type: [PowerLogPeriodDto] }) periods!: PowerLogPeriodDto[];
  @ApiProperty() totalAvailableSeconds!: number;
  @ApiProperty() totalUnavailableSeconds!: number;
  @ApiProperty({ nullable: true }) totalGeneratorSeconds!: number | null;
  @ApiProperty() totalSeconds!: number;
}

/**
 * Body of `POST /internal/v1/buildings/{id}/power-logs`.
 *
 * Mirrors `PowerLogsRequest` (`startDate`/`endDate` ISO strings).
 */
export class PowerLogsRequestDto {
  @ApiProperty({ type: String, format: "date-time" })
  @IsString()
  @MaxLength(64)
  startDate!: string;

  @ApiProperty({ type: String, format: "date-time" })
  @IsString()
  @MaxLength(64)
  endDate!: string;
}

/** One Yasno region with its providers, as `fetch_regions` normalises it. */
export class YasnoRegionDto {
  @ApiProperty() id!: number;
  @ApiProperty() value!: string;
  @ApiProperty() label!: string;
  @ApiProperty({
    type: "array",
    items: {
      type: "object",
      properties: {
        id: { type: "number" },
        name: { type: "string" },
      },
      required: ["id", "name"],
    },
  })
  dsos!: { id: number; name: string }[];
}

/** One Yasno provider (DSO) for a region. */
export class YasnoProviderDto {
  @ApiProperty() id!: number;
  @ApiProperty() name!: string;
}

/**
 * Mirrors `SettingResponse` (`back-end/app/models/api/settings.py`).
 *
 * `value`/`defaultValue` are `SystemSettingValue`: number, string, boolean,
 * datetime (ISO string on the wire) or a localized-text map.
 */
export class SettingResponseDto {
  @ApiProperty() key!: string;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  label!: Record<string, string>;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  description!: Record<string, string>;
  @ApiProperty({
    enum: [
      "number",
      "text",
      "datetime",
      "timestamp",
      "boolean",
      "select",
      "localizable_text",
    ],
  })
  setting_type!: string;
  @ApiProperty({ description: "Default value (`SystemSettingValue`)." })
  default_value!: unknown;
  @ApiProperty({
    nullable: true,
    description: "Current value, or null when unset (`SystemSettingValue`).",
  })
  value!: unknown;
  @ApiProperty({
    nullable: true,
    type: "object",
    additionalProperties: true,
    description: "Validation rules (min/max, regex, options), when present.",
  })
  validation!: Record<string, unknown> | null;
  @ApiProperty() editable!: boolean;
  @ApiProperty({ description: "Owning category id." })
  category_id!: string;
  @ApiProperty({ type: String, format: "date-time" }) created_at!: string;
  @ApiProperty({ type: String, format: "date-time" }) updated_at!: string;
}

/** Mirrors `CategorySettingsResponse`. */
export class CategorySettingsResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  label!: Record<string, string>;
  @ApiProperty({ type: [SettingResponseDto] }) settings!: SettingResponseDto[];
}

/** Mirrors `SettingsGroupedResponse`. */
export class SettingsGroupedResponseDto {
  @ApiProperty({
    type: "object",
    additionalProperties: {
      $ref: "#/components/schemas/CategorySettingsResponseDto",
    },
  })
  categories!: Record<string, CategorySettingsResponseDto>;
}

/** Mirrors `OutagesScheduleConfig`. */
export class OutagesScheduleConfigDto {
  @ApiProperty() enable!: boolean;
  @ApiProperty({
    nullable: true,
    description: "Yasno region id (number) or legacy region name (string).",
  })
  regionId!: number | string | null;
  @ApiProperty({
    nullable: true,
    description: "Yasno provider id (number) or legacy provider name (string).",
  })
  dsoId!: number | string | null;
  @ApiProperty({ nullable: true }) queue!: string | null;
}

/**
 * Mirrors `DashboardConfigResponse` (shared dashboard API).
 *
 * `enableOutagesSchedule`/`outagesScheduleQueue` are excluded from the
 * legacy serialization; they are carried here so the back-end's legacy
 * alias route (`GET /api/buildings/dashboardConfig`) can reshape the
 * payload without a second call.
 */
export class DashboardConfigResponseDto {
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  title!: Record<string, string>;
  @ApiProperty({ type: OutagesScheduleConfigDto })
  outagesSchedule!: OutagesScheduleConfigDto;
  @ApiProperty() enableOutagesSchedule!: boolean;
  @ApiProperty({ nullable: true }) outagesScheduleQueue!: string | null;
}

/** Mirrors `BuildingSummaryResponse` (shared dashboard API). */
export class BuildingSummaryResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) isGridAvailable!: boolean | null;
  @ApiProperty({ nullable: true }) gridAvailabilityPct!: number | null;
  @ApiProperty({ nullable: true }) hasMixedReporterStates!: boolean | null;
  @ApiProperty({ nullable: true }) isCharging!: boolean | null;
  @ApiProperty({ nullable: true }) isDischarging!: boolean | null;
  @ApiProperty({ nullable: true }) isOffline!: boolean | null;
  @ApiProperty({ nullable: true }) batteryPercent!: number | null;
  @ApiProperty({
    nullable: true,
    description: "Deprecated string form; use `consumptionPowerWatts`.",
  })
  consumptionPower!: string | null;
  @ApiProperty({
    nullable: true,
    description: "Deprecated string form; use `batteryDischargeTimeSeconds`.",
  })
  batteryDischargeTime!: string | null;
  @ApiProperty({
    nullable: true,
    description: "Deprecated string form; use `batteryChargeTimeSeconds`.",
  })
  batteryChargeTime!: string | null;
  @ApiProperty({
    enum: ["None", "Grid", "Generator", "Solar", "Recuperation"],
  })
  chargeSource!: string;
  @ApiProperty({
    nullable: true,
    description: "Deprecated kW form; use `chargePowerWatts`.",
  })
  chargePower!: number | null;
  @ApiProperty({ nullable: true }) consumptionPowerWatts!: number | null;
  @ApiProperty({ nullable: true }) chargePowerWatts!: number | null;
  @ApiProperty({ nullable: true }) batteryDischargeTimeSeconds!: number | null;
  @ApiProperty({ nullable: true }) batteryChargeTimeSeconds!: number | null;
}

/** Mirrors `BuildingWithSummaryResponse` (summary + building fields). */
export class BuildingWithSummaryResponseDto extends BuildingSummaryResponseDto {
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  name!: Record<string, string>;
  @ApiProperty() color!: string;
  @ApiProperty({ description: "Whether a station is bound to the building." })
  hasBoundStation!: boolean;
  @ApiProperty() order!: number;
}

/** Body of `POST /internal/v1/buildings/summary`. Mirrors `BuildingsSummaryRequest`. */
export class BuildingsSummaryRequestDto {
  @ApiProperty({ type: [String], description: "Building ids to summarize." })
  @IsArray()
  @IsString({ each: true })
  buildingIds!: string[];
}

/**
 * Body of `POST /internal/v1/stations-data/query`.
 *
 * Mirrors `StationsDataRequest`: exactly one of `lastSeconds` or a
 * `startDate`/`endDate` range; `recordsCount` defaults to 250.
 */
export class StationsDataQueryDto {
  @ApiPropertyOptional({
    description: "Window size in seconds (alternative to the date range).",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  lastSeconds?: number;

  @ApiPropertyOptional({ type: String, format: "date-time" })
  @IsOptional()
  @IsString()
  startDate?: string;

  @ApiPropertyOptional({ type: String, format: "date-time" })
  @IsOptional()
  @IsString()
  endDate?: string;

  @ApiPropertyOptional({ description: "Downsample target. Defaults to 250." })
  @IsOptional()
  @IsInt()
  @Min(0)
  recordsCount?: number;

  @ApiPropertyOptional({
    description:
      "Request language for the station alias name (`en` or `uk`). Defaults to `en`.",
    enum: ["en", "uk"],
  })
  @IsOptional()
  @IsIn(["en", "uk"])
  language?: string;
}

/** One downsampled point of `POST /internal/v1/stations-data/query`. */
export class StationsDataPointDto {
  @ApiProperty({ nullable: true }) batterySoc!: number | null;
  @ApiProperty() dischargePower!: number;
  @ApiProperty() chargePower!: number;
  @ApiProperty() consumptionPower!: number;
  @ApiProperty({ type: String, format: "date-time" }) date!: string;
}

/** One station series of `POST /internal/v1/stations-data/query`. */
export class StationsDataSeriesDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) name!: string | null;
  @ApiProperty({ type: [StationsDataPointDto] }) data!: StationsDataPointDto[];
}

/** One full measurement of `GET /internal/v1/stations-data/{id}`. */
export class StationDataRecordDto {
  @ApiProperty({ nullable: true }) id!: string | null;
  @ApiProperty({ nullable: true }) stationId!: string | null;
  @ApiProperty({ nullable: true }) batteryPower!: number | null;
  @ApiProperty({ nullable: true }) batterySoc!: number | null;
  @ApiProperty({ nullable: true }) chargePower!: number | null;
  @ApiProperty({ nullable: true }) code!: string | null;
  @ApiProperty({ nullable: true }) consumptionPower!: number | null;
  @ApiProperty({ nullable: true }) dischargePower!: number | null;
  @ApiProperty({ nullable: true }) generationPower!: number | null;
  @ApiProperty({ nullable: true }) gridPower!: number | null;
  @ApiProperty({ nullable: true }) irradiateIntensity!: number | null;
  @ApiProperty({ nullable: true, type: String, format: "date-time" })
  lastUpdateTime!: string | null;
  @ApiProperty({ nullable: true }) msg!: string | null;
  @ApiProperty({ nullable: true }) purchasePower!: number | null;
  @ApiProperty({ nullable: true }) requestId!: string | null;
  @ApiProperty({ nullable: true }) wirePower!: number | null;
}

/** Station header of `GET /internal/v1/stations-data/{id}`. */
export class StationDetailsHeaderDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) stationId!: number | null;
  @ApiProperty({ nullable: true }) stationName!: string | null;
  @ApiProperty({ nullable: true }) connectionStatus!: string | null;
  @ApiProperty({ nullable: true }) gridInterconnectionType!: string | null;
  @ApiProperty({ nullable: true, type: String, format: "date-time" })
  lastUpdateTime!: string | null;
  @ApiProperty({ nullable: true }) installedCapacity!: number | null;
  @ApiProperty({ nullable: true }) batteryCapacity!: number | null;
}

/** Response of `GET /internal/v1/stations-data/{id}`. */
export class StationDetailsResponseDto {
  @ApiProperty({ type: StationDetailsHeaderDto })
  station!: StationDetailsHeaderDto;
  @ApiProperty({ type: [StationDataRecordDto] }) data!: StationDataRecordDto[];
  @ApiProperty() dataCount!: number;
}

/** Mirrors `LookupValue`. */
export class LookupValueDto {
  @ApiProperty() value!: string;
  @ApiProperty() text!: string;
}

/** Mirrors `PushDeviceResponse` (shared push API). */
export class PushDeviceAdminResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ["android", "ios", "web"] }) platform!: string;
  @ApiProperty() language!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ type: [String] }) disabledTopics!: string[];
  @ApiProperty({ type: [String] }) buildings!: string[];
  @ApiProperty({ nullable: true }) appVersion!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: String, format: "date-time" }) lastSeen!: string;
}

/** Mirrors `LoginHistoryItemResponse`. */
export class LoginHistoryItemResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ type: String, format: "date-time" }) loginTime!: string;
  @ApiProperty({ nullable: true }) ipAddress!: string | null;
}

/** Response of `GET /internal/v1/visits/stats`. */
export class VisitStatsResponseDto {
  @ApiProperty() totalVisitors!: number;
  @ApiProperty() dailyVisitors!: number;
}

/**
 * Body of `POST /internal/v1/visits/add`. Mirrors the legacy
 * `POST /api/visit/add?type=…&date=…` query: `total` increments the
 * all-time counter, `daily` the counter for `date` (the back-end resolves
 * the legacy parse-with-fallback-to-today rule before calling).
 */
export class VisitAddRequestDto {
  @ApiProperty({ enum: ["total", "daily"] })
  @IsIn(["total", "daily"])
  type!: "total" | "daily";

  @ApiPropertyOptional({
    description: "ISO date (`YYYY-MM-DD`) for `daily`; defaults to today.",
  })
  @IsOptional()
  // Strict calendar-date shape only: @IsDateString() also accepts full
  // datetimes, which the service cannot honour (it pins UTC midnight).
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;
}

/** Body of `POST /internal/v1/messages/get-channel`. Mirrors the legacy `getChannel` payload. */
export class GetChannelRequestDto {
  @ApiProperty({ description: "Telegram channel id (e.g. `-100…`)." })
  @IsString()
  channelId!: string;

  @ApiProperty({ description: "Bot whose token resolves the channel." })
  @IsString()
  botId!: string;
}

/** Response of `POST /internal/v1/messages/get-channel`. */
export class GetChannelResponseDto {
  @ApiProperty({
    description:
      "Resolved channel title, or the legacy `Invalid channel identifier` placeholder.",
  })
  channelName!: string;
}

/** Mirrors `PushTopicResponse` (public enabled-topics shape). */
export class PushTopicPublicResponseDto {
  @ApiProperty() key!: string;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  name!: Record<string, string>;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  description!: Record<string, string>;
}

/** Body of `POST /internal/v1/push-devices/register`. Mirrors `PushDeviceRegisterRequest`. */
export class PushDeviceRegisterRequestDto {
  @ApiProperty({ minLength: 1, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  token!: string;

  @ApiProperty({ enum: ["android", "ios", "web"] })
  @IsIn(["android", "ios", "web"])
  platform!: "android" | "ios" | "web";

  @ApiPropertyOptional({ description: "Defaults to `uk`." })
  @IsOptional()
  @IsString()
  language?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  appVersion?: string | null;
}

/** Body of `POST /internal/v1/push-devices/invalid-tokens`: FCM-rejected tokens to purge. */
export class PushDeviceInvalidTokensRequestDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  tokens!: string[];
}

/** Body of `POST /internal/v1/push-devices/current` and `/unregister`. Mirrors `PushDeviceTokenRequest`. */
export class PushDeviceTokenRequestDto {
  @ApiProperty({ minLength: 1, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  token!: string;
}

/** Body of `POST /internal/v1/push-devices/subscriptions`. Mirrors `PushDeviceSubscriptionsRequest`. */
export class PushDeviceSubscriptionsRequestDto {
  @ApiProperty({ minLength: 1, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  token!: string;

  @ApiPropertyOptional({ description: "Defaults to `true`." })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ type: [String], description: "Defaults to `[]`." })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  disabledTopics?: string[];

  @ApiPropertyOptional({ type: [String], description: "Defaults to `[]`." })
  @IsOptional()
  @IsArray()
  @Matches(OBJECT_ID_PATTERN, { each: true })
  buildings?: string[];
}

/** Mirrors `UnitSchedule` from the Redis `outages_schedule` hash. */
export class UnitScheduleDto {
  @ApiProperty({
    type: "array",
    items: {
      type: "object",
      properties: {
        slots: {
          type: "array",
          items: {
            type: "object",
            properties: {
              start: { type: "number" },
              end: { type: "number" },
              type: { type: "string" },
            },
            required: ["start", "end", "type"],
          },
        },
        date: { type: "string" },
        status: { type: "string" },
      },
      required: ["slots", "date", "status"],
    },
  })
  days!: {
    slots: { start: number; end: number; type: string }[];
    date: string;
    status: string;
  }[];
  @ApiProperty({ type: String, format: "date-time" }) updatedOn!: string;
}
