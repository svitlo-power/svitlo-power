import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";

/**
 * Wire DTOs for the `/internal/v1` surface.
 *
 * These are the published contract: the OpenAPI document in
 * `processing/contracts/processing-api.v1.openapi.json` is generated from them
 * and the drift test fails when they change. Field names and nullability are
 * therefore part of the API, not implementation detail.
 *
 * The query DTOs mirror the legacy `PagingConfig`, `SortingConfig` and
 * `FilterConfig` exactly, including `page` being **zero-based** and `pageSize`
 * having no default.
 */

/** Mirrors `app.models.paging_config.PagingConfig`. `page` is zero-based. */
export class PagingConfigDto {
  @ApiProperty({ description: "Zero-based page index." })
  @IsInt()
  @Min(0)
  page!: number;

  @ApiProperty({ description: "Rows per page. No default and no cap." })
  @IsInt()
  @Min(1)
  pageSize!: number;
}

/** Mirrors `app.models.paging_config.PagingInfo`. */
export class PagingInfoDto extends PagingConfigDto {
  @ApiProperty({ description: "Total rows matching the query." })
  @IsInt()
  @Min(0)
  total!: number;
}

/** Mirrors `app.models.sorting_config.SortingConfig`. */
export class SortingConfigDto {
  @ApiProperty({ description: "Column to sort on." })
  @IsString()
  @MaxLength(128)
  column!: string;

  @ApiProperty({ enum: ["asc", "desc"] })
  @IsIn(["asc", "desc"])
  order!: "asc" | "desc";
}

/** Mirrors `app.models.column_data_type.ColumnDataType`. */
export enum ColumnDataTypeDto {
  Text = 1,
  Number = 2,
  DateTime = 4,
  Boolean = 8,
  Id = 16,
}

/** Mirrors `app.models.date_value.DateValue` — matches the whole day. */
export class DateValueDto {
  @ApiProperty({ type: String, format: "date-time" })
  @IsString()
  value!: string;
}

/** Mirrors `app.models.date_range_value.DateRangeValue`. */
export class DateRangeValueDto {
  @ApiProperty({ type: String, format: "date-time" })
  @IsString()
  start!: string;

  @ApiProperty({ type: String, format: "date-time" })
  @IsString()
  end!: string;
}

/**
 * Mirrors `app.models.filter_config.FilterConfig`.
 *
 * `value` is deliberately `unknown` on the wire: the legacy model narrows it by
 * `dataType` at runtime, so a single DTO keeps the published shape stable while
 * the repository applies the per-type semantics.
 */
export class FilterConfigDto {
  @ApiProperty({ description: "Column to filter on." })
  @IsString()
  @MaxLength(128)
  column!: string;

  @ApiProperty({
    enum: ColumnDataTypeDto,
    description: "Value type, which selects the comparison semantics.",
  })
  @IsIn([1, 2, 4, 8, 16])
  dataType!: ColumnDataTypeDto;

  @ApiProperty({
    description:
      "Date filters take a DateValue or DateRangeValue; other types take a scalar or ObjectId string.",
  })
  // `@IsDefined` whitelists the field for the global ValidationPipe
  // (`forbidNonWhitelisted`): without a validator decorator the pipe
  // rejects every filter value as an unknown property.
  @IsDefined()
  value!: unknown;
}

/**
 * Body of `POST /internal/v1/ext-data`.
 *
 * Mirrors `ExtDataCreateRequest`, where `received_at` is optional and defaults
 * to now.
 */
export class ExtDataCreateDto {
  @ApiProperty({ description: "Reporting user id." })
  @IsString()
  @MaxLength(64)
  userId!: string;

  @ApiProperty({ description: "Reported grid state." })
  @IsBoolean()
  gridState!: boolean;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    description: "Defaults to the current time.",
  })
  @IsOptional()
  @IsString()
  receivedAt?: string;
}

export class BotResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) token!: string | null;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ description: "Whether the Telegram webhook is registered." })
  hookEnabled!: boolean;
}

export class AllowedChatResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) chatId!: string | null;
  @ApiProperty({ nullable: true, description: "Resolved bot `Link`." })
  botId!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) approveDate!: string;
}

export class ChatRequestResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) chatId!: string | null;
  @ApiProperty({ nullable: true, description: "Resolved bot `Link`." })
  botId!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) requestDate!: string;
}

export class MessageResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) channelId!: string | null;
  @ApiProperty({ nullable: true }) name!: string | null;
  @ApiProperty({ nullable: true }) messageTemplate!: string | null;
  @ApiProperty({ nullable: true }) shouldSendTemplate!: string | null;
  @ApiProperty({ nullable: true }) timeoutTemplate!: string | null;
  @ApiProperty({ nullable: true }) templateMacros!: string | null;
  @ApiProperty({ nullable: true, description: "Resolved bot `Link`." })
  botId!: string | null;
  @ApiProperty({ nullable: true, type: String, format: "date-time" })
  lastSentTime!: string | null;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ nullable: true }) language!: string | null;
  @ApiProperty({
    type: [String],
    description: "Resolved station `Link` ids.",
  })
  stationIds!: string[];
  @ApiProperty({
    description:
      "Phase 6.1 delivery gate. The Processor delivers only `true`; the legacy sender only `false`.",
  })
  migrated!: boolean;
}

export class ExtDeviceResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() macAddress!: string;
  @ApiProperty() fwVersion!: string;
  @ApiProperty() fsVersion!: string;
  @ApiProperty() uptime!: number;
  @ApiProperty({ type: String, format: "date-time" }) updatedAt!: string;
  @ApiProperty({ nullable: true, description: "Resolved owner `Link`." })
  userId!: string | null;
}

export class PushTopicResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() key!: string;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  name!: Record<string, string>;
  @ApiProperty({ type: "object", additionalProperties: { type: "string" } })
  description!: Record<string, string>;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() order!: number;
}

/**
 * Response of `POST /internal/v1/stations/{id}/sync` (#226).
 *
 * `{id}` is the station's Mongo `_id`. The sync refreshes the station through
 * its Deye connection and returns the station as stored.
 */
export class StationSyncResponseDto {
  @ApiProperty({ description: "Station Mongo `_id`." }) id!: string;
  @ApiProperty({
    nullable: true,
    description: "Deye station id, used for API calls.",
  })
  stationId!: number | null;
  @ApiProperty({
    nullable: true,
    description: "Owning Deye connection id.",
  })
  connectionId!: string | null;
}

export class StationConnectionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() baseUrl!: string;
  @ApiProperty() appId!: string;
  @ApiProperty({
    description:
      "Fernet ciphertext. Decrypt with `SecretCipher`; a `SECRET_KEY` mismatch raises.",
  })
  appSecret!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ description: "Fernet ciphertext." }) password!: string;
  @ApiProperty() syncStationsOnPoll!: boolean;
}

export class LoginHistoryResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) userId!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) loginTime!: string;
  @ApiProperty({ nullable: true }) ipAddress!: string | null;
}

/**
 * Error body every route returns.
 *
 * `401` means "missing or wrong token" **and** "no token configured": the
 * Processor fails closed. The back-end's own `require_internal_token` answers
 * `503` for an unconfigured token, so a proxy client must not conflate the two.
 */
export class ErrorResponseDto {
  @ApiProperty({ example: "Internal API token is not configured" })
  message!: string;

  @ApiProperty({ example: "Unauthorized" }) error!: string;

  @ApiProperty({ example: 401 }) statusCode!: number;
}

/** Domain user view. Identity (JWT/OIDC) is out of Phase 6. */
export class UserResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() isReporter!: boolean;
  @ApiProperty() isAdmin!: boolean;
  @ApiProperty({
    enum: ["ping", "event", null],
    nullable: true,
    description: "Reporting mode.",
  })
  reportMode!: "ping" | "event" | null;
  @ApiProperty({
    description:
      "Whether an API key is set. The key itself is a credential and is never returned.",
  })
  hasApiKey!: boolean;
  @ApiProperty({
    nullable: true,
    description:
      "Stored reporter API key. Carried only on the admin read surface (#217), which mirrors the legacy `apiKey` field the admin UI displays; the domain view above keeps exposing presence only.",
  })
  apiKey!: string | null;
}
