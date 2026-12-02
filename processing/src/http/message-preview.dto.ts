import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

/**
 * Body of `POST /internal/v1/messages/preview`.
 *
 * A 1:1 port of `MessagePreviewRequest`
 * (`back-end/app/models/api/messages.py`). Field names, aliases and the
 * envelope are what the admin UI depends on, so this is deliberately not
 * redesigned.
 *
 * `id` only supplies `last_sent_time`: a draft is never persisted.
 */
export class MessagePreviewRequestDto {
  @ApiPropertyOptional({
    description:
      "Existing message id. Only used to read `last_sent_time`; nothing is persisted.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  @ApiProperty({ description: "Message name, for logging only." })
  @IsString()
  @MaxLength(256)
  name!: string;

  @ApiProperty({
    description: "Body of `messageTemplate(stations, station, data)`.",
  })
  @IsString()
  messageTemplate!: string;

  @ApiProperty({
    description: "Body of `timeoutTemplate(stations, station, data)`.",
  })
  @IsString()
  timeoutTemplate!: string;

  @ApiPropertyOptional({
    description:
      "Body of `shouldSendTemplate(stations, station, data)`. A missing template sends.",
  })
  @IsOptional()
  @IsString()
  shouldSendTemplate?: string;

  @ApiPropertyOptional({
    description:
      "Plain code (function/const declarations) prepended to every render.",
  })
  @IsOptional()
  @IsString()
  templateMacros?: string;

  @ApiProperty({
    type: [String],
    description: "Station document ids to render.",
  })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @Type(() => String)
  stations!: string[];

  @ApiProperty({ description: "Culture code, e.g. `en` or `uk`." })
  @IsString()
  @MaxLength(8)
  language!: string;
}

/** Response of `POST /internal/v1/messages/preview`. */
export class MessagePreviewResponseDto {
  @ApiProperty({
    description: "Always true: a render failure is an error response.",
  })
  success!: boolean;

  @ApiProperty({ description: "Rendered message body." })
  message!: string;

  @ApiProperty({ description: "Whether the message should be sent." })
  shouldSend!: boolean;

  @ApiProperty({ description: "Send timeout in seconds." })
  timeout!: number;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "Next send time.",
  })
  nextSendTime!: string;

  @ApiPropertyOptional({
    description:
      "Collected template data and requests. Null when nothing was collected.",
  })
  data!: Record<string, unknown> | null;
}
