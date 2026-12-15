import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { OBJECT_ID_PATTERN } from "@svitlo-power/shared-typescript";
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  registerDecorator,
  ValidateIf,
  ValidateNested,
  type ValidationOptions,
} from "class-validator";
import { Type } from "class-transformer";

/**
 * Wire DTOs for the Phase 6.2b admin mutation surface (#218).
 *
 * Request bodies mirror the legacy admin request models field for field, so
 * the back-end proxy can forward the legacy payload unchanged. Responses
 * mirror the legacy `{success, id}` envelopes where the legacy route had
 * one; the Processing additionally returns the stored record where the
 * legacy route returned only the id, which the proxy strips back down.
 */

/** Legacy `{success, id}` envelope returned by most admin writes. */
export class MutationResultDto {
  @ApiProperty() success!: boolean;
  @ApiProperty({ description: "Affected document id." }) id!: string;
}

/** Body of `POST/PATCH /internal/v1/buildings`. Mirrors `SaveBuildingRequest`. */
export class SaveBuildingRequestDto {
  @ApiPropertyOptional({
    type: "object",
    additionalProperties: { type: "string" },
    description: "Localized building name.",
  })
  @IsOptional()
  @IsObject()
  name?: Record<string, string>;

  @ApiPropertyOptional({ description: "Hex colour, defaults to `#FFFFFF`." })
  @IsOptional()
  @IsString()
  color?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "Bound station id, or null for none.",
  })
  @IsOptional()
  @Matches(OBJECT_ID_PATTERN)
  stationId?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: "Reporter user ids.",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Matches(OBJECT_ID_PATTERN, { each: true })
  reportUserIds?: string[];

  @ApiProperty({ description: "Whether the building is enabled." })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ description: "Display order." })
  @IsInt()
  order!: number;
}

/**
 * Every value of a plain object must be a string (localized-text maps).
 * class-validator has no record-value check; legacy Pydantic
 * `dict[str, str]` rejects non-string values with 422.
 */
function IsStringRecord(validationOptions?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: "isStringRecord",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return (
            value !== null &&
            typeof value === "object" &&
            !Array.isArray(value) &&
            Object.values(value).every((entry) => typeof entry === "string")
          );
        },
      },
    });
  };
}

/** Body of `PATCH /internal/v1/stations/{id}`. Mirrors the legacy `PUT /api/stations/save` payload. */
export class SaveStationRequestDto {
  @ApiProperty({ description: "Whether the station is enabled." })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ description: "Display order." })
  @IsInt()
  order!: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "Battery capacity in kWh, or null.",
  })
  @IsOptional()
  @IsNumber()
  batteryCapacity?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: "object",
    additionalProperties: { type: "string" },
    description: "Localized station alias, or null.",
  })
  @IsOptional()
  @IsObject()
  @IsStringRecord()
  alias?: Record<string, string> | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "Discharge SOC override; null clears it (falls back to the global setting).",
  })
  @IsOptional()
  @IsInt()
  dischargeTargetSoc?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "Charge SOC override; null clears it (falls back to the global setting).",
  })
  @IsOptional()
  @IsInt()
  chargeTargetSoc?: number | null;
}

/** Body of `PUT /internal/v1/settings/{key}`. Mirrors `SettingUpdateRequest`. */
export class SettingUpdateRequestDto {
  @ApiProperty({
    description:
      "New value (`SystemSettingValue`): number, string, boolean, datetime or localized-text map.",
  })
  @IsDefined()
  value!: unknown;
}

/** Body of `POST /internal/v1/settings/bulk`. Mirrors `SettingBulkUpdateRequest`. */
export class SettingBulkUpdateRequestDto {
  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "Map of setting key to new value.",
  })
  @IsObject()
  updates!: Record<string, unknown>;
}

/**
 * A configured schedule location: a positive integer id or a non-blank
 * string. Mirrors the location half of legacy
 * `OutagesScheduleConfig.validate_enabled_configuration`.
 */
function IsScheduleLocation(validationOptions?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: "isScheduleLocation",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return (
            (typeof value === "number" &&
              Number.isInteger(value) &&
              value > 0) ||
            (typeof value === "string" && value.trim().length > 0)
          );
        },
      },
    });
  };
}

/** Mirrors `OutagesScheduleConfig` (nested dashboard schedule). */
export class OutagesScheduleConfigDto {
  @ApiProperty({ description: "Whether the schedule is enabled." })
  @IsBoolean()
  enable!: boolean;

  // No @IsOptional here: it would skip validation for null even when
  // enabled. @ValidateIf alone gates on `enable` (legacy
  // validate_enabled_configuration): disabled schedules accept anything,
  // enabled ones require region + DSO + queue.
  @ApiPropertyOptional({
    nullable: true,
    description: "Yasno region id or name.",
  })
  @ValidateIf((o) => o.enable === true)
  @IsScheduleLocation({
    message: "Enabled outages schedule requires region, DSO, and queue",
  })
  regionId?: number | string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Yasno provider (DSO) id or name.",
  })
  @ValidateIf((o) => o.enable === true)
  @IsScheduleLocation({
    message: "Enabled outages schedule requires region, DSO, and queue",
  })
  dsoId?: number | string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Queue name, e.g. `1.1`.",
  })
  @IsString()
  @ValidateIf((o) => o.enable === true)
  @IsScheduleLocation({
    message: "Enabled outages schedule requires region, DSO, and queue",
  })
  queue?: string | null;
}

/** Body of `PUT /internal/v1/dashboard-config`. Mirrors `SaveDashboardConfigRequest`. */
export class SaveDashboardConfigRequestDto {
  @ApiProperty({
    type: "object",
    additionalProperties: { type: "string" },
    description: "Localized dashboard title.",
  })
  @IsObject()
  title!: Record<string, string>;

  @ApiPropertyOptional({
    type: OutagesScheduleConfigDto,
    nullable: true,
    description: "Outage schedule selection.",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => OutagesScheduleConfigDto)
  outagesSchedule?: OutagesScheduleConfigDto | null;
}

/** Body of `POST /internal/v1/bots`. Mirrors `CreateBotRequest`. */
export class CreateBotRequestDto {
  @ApiProperty({ description: "Telegram bot token." })
  @IsString()
  @MinLength(1)
  token!: string;

  @ApiProperty({ description: "Whether the bot is enabled." })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ description: "Whether the Telegram webhook is registered." })
  @IsBoolean()
  hookEnabled!: boolean;
}

/** Body of `PUT /internal/v1/bots/{id}`. Mirrors `UpdateBotRequest`. */
export class UpdateBotRequestDto {
  @ApiProperty({ description: "Whether the bot is enabled." })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ description: "Whether the Telegram webhook is registered." })
  @IsBoolean()
  hookEnabled!: boolean;
}

/** Body of `POST /internal/v1/users`. Mirrors the legacy create half of `PUT /api/users/save`. */
export class CreateUserRequestDto {
  @ApiProperty({ description: "Login name." })
  @IsString()
  @MinLength(1)
  name!: string;

  @ApiProperty({ description: "Whether the user is active." })
  @IsBoolean()
  isActive!: boolean;

  @ApiProperty({ description: "Whether the user reports grid state." })
  @IsBoolean()
  isReporter!: boolean;

  @ApiPropertyOptional({
    enum: ["ping", "event"],
    nullable: true,
    description: "Reporting mode; required for reporters.",
  })
  @IsOptional()
  @IsIn(["ping", "event"])
  reportMode?: "ping" | "event" | null;
}

/** Body of `PUT /internal/v1/users/{id}`. Mirrors the legacy update half of `PUT /api/users/save`. */
export class UpdateUserRequestDto extends CreateUserRequestDto {}

/** Response of `POST /internal/v1/users`: the new id plus the password-reset token for non-reporters. */
export class CreateUserResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({
    nullable: true,
    description:
      "Password-reset token for non-reporter users; null for reporters.",
  })
  resetToken!: string | null;
}

/** Response of `POST /internal/v1/users/{id}/reporter-token`. */
export class ReporterTokenResponseDto {
  @ApiProperty({ description: "Generated reporter API key / JWT." })
  token!: string;
}

/** Body of `POST /internal/v1/allowed-chats`: direct allow without a pending request. */
export class CreateAllowedChatRequestDto {
  @ApiProperty({ description: "Telegram chat id." })
  @IsString()
  @MinLength(1)
  chatId!: string;

  @ApiProperty({ description: "Bot the chat is allowed on." })
  @IsString()
  @Matches(OBJECT_ID_PATTERN)
  botId!: string;
}

/** Body of `PATCH /internal/v1/chat-requests/{id}`: approve or reject a pending request. */
export class PatchChatRequestDto {
  @ApiProperty({
    enum: ["approved", "rejected"],
    description:
      "`approved` moves the request to allowed chats; `rejected` drops it.",
  })
  @IsIn(["approved", "rejected"])
  state!: "approved" | "rejected";
}

/** Body of `POST /internal/v1/messages`. Mirrors `MessageCreateRequest`. */
export class CreateMessageRequestDto {
  @ApiProperty({ description: "Message name." })
  @IsString()
  name!: string;

  @ApiProperty({ description: "Telegram channel id." })
  @IsString()
  channelId!: string;

  @ApiProperty({ type: [String], description: "Bound station ids." })
  @IsArray()
  @IsString({ each: true })
  @Matches(OBJECT_ID_PATTERN, { each: true })
  stations!: string[];

  @ApiProperty({ description: "Bot that sends the message." })
  @IsString()
  @Matches(OBJECT_ID_PATTERN)
  botId!: string;

  @ApiPropertyOptional({ nullable: true, description: "Template macros code." })
  @IsOptional()
  @IsString()
  templateMacros?: string | null;

  @ApiProperty({
    description: "`messageTemplate(stations, station, data)` body.",
  })
  @IsString()
  messageTemplate!: string;

  @ApiProperty({
    description: "`shouldSendTemplate(stations, station, data)` body.",
  })
  @IsString()
  shouldSendTemplate!: string;

  @ApiProperty({
    description: "`timeoutTemplate(stations, station, data)` body.",
  })
  @IsString()
  timeoutTemplate!: string;

  @ApiProperty({ description: "Whether the message is enabled." })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ description: "Culture code, e.g. `en` or `uk`." })
  @IsString()
  language!: string;
}

/** Body of `PUT /internal/v1/messages/{id}`. Mirrors `MessageUpdateRequest`. */
export class UpdateMessageRequestDto extends CreateMessageRequestDto {}

/** Body of `PATCH /internal/v1/messages/{id}/state`. Mirrors `SaveMessageStateRequest`. */
export class SaveMessageStateRequestDto {
  @ApiProperty({ description: "New enabled state." })
  @IsBoolean()
  enabled!: boolean;
}

/** Body of `PATCH /internal/v1/push-topics/{key}`. Mirrors `PushTopicStateRequest`. */
export class PushTopicStateRequestDto {
  @ApiProperty({ description: "New enabled state." })
  @IsBoolean()
  enabled!: boolean;
}

/** Body of `POST /internal/v1/ext-data`. Mirrors `ExtDataCreateRequest`. */
export class ExtDataCreateRequestDto {
  @ApiProperty({ description: "Reporting user id." })
  @Matches(OBJECT_ID_PATTERN)
  userId!: string;

  @ApiProperty({ description: "Reported grid state." })
  @IsBoolean()
  gridState!: boolean;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "Observation time; defaults to now.",
  })
  @IsOptional()
  @IsDateString()
  receivedAt?: string | null;
}

/** Response of `POST /internal/v1/ext-data`. */
export class ExtDataCreateResponseDto {
  @ApiProperty() id!: string;
}

/** Body of `POST /internal/v1/station-connections`. Mirrors `CreateStationConnectionRequest`. */
export class CreateStationConnectionRequestDto {
  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  name!: string;

  @ApiProperty({ minLength: 1, maxLength: 256 })
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  baseUrl!: string;

  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  appId!: string;

  @ApiProperty({
    minLength: 1,
    description: "Deye app secret (stored encrypted).",
  })
  @IsString()
  @MinLength(1)
  appSecret!: string;

  @ApiProperty({ minLength: 1, maxLength: 256 })
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  email!: string;

  @ApiProperty({
    minLength: 1,
    description: "Deye password (stored encrypted).",
  })
  @IsString()
  @MinLength(1)
  password!: string;

  @ApiPropertyOptional({ description: "Sync stations on each poll." })
  @IsOptional()
  @IsBoolean()
  syncStationsOnPoll?: boolean;
}

/** Body of `PUT /internal/v1/station-connections/{id}`. Mirrors `UpdateStationConnectionRequest`. */
export class UpdateStationConnectionRequestDto {
  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  name!: string;

  @ApiProperty({ minLength: 1, maxLength: 256 })
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  baseUrl!: string;

  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  appId!: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "New app secret; empty/absent keeps the stored value.",
  })
  @IsOptional()
  @IsString()
  appSecret?: string | null;

  @ApiProperty({ minLength: 1, maxLength: 256 })
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  email!: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "New password; empty/absent keeps the stored value.",
  })
  @IsOptional()
  @IsString()
  password?: string | null;

  @ApiPropertyOptional({ description: "Sync stations on each poll." })
  @IsOptional()
  @IsBoolean()
  syncStationsOnPoll?: boolean;
}
