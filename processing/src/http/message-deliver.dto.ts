import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

/**
 * Body of `POST /internal/v1/messages/deliver`.
 *
 * The content arrives **already rendered**: the back-end owns the legacy Jinja2
 * generator and hands the result over, so the Processor never evaluates a
 * template on the delivery path and preview cannot diverge from delivery.
 *
 * `deliveryId` is computed by the back-end from the message identity plus the
 * scheduled tick — never from the rendered content — so a re-render of the same
 * tick dedups.
 */
export class MessageDeliverRequestDto {
  @ApiProperty({
    description:
      "Back-end-computed sha256 prefix of `template_id|recipient_id|scheduled_at_iso|params_json`.",
  })
  @IsString()
  @MaxLength(64)
  deliveryId!: string;

  @ApiPropertyOptional({ description: "Message definition id." })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  messageId?: string;

  @ApiProperty({ description: "Bot document id whose token sends." })
  @IsString()
  @MaxLength(64)
  botId!: string;

  @ApiProperty({ description: "Telegram chat id." })
  @IsString()
  @MaxLength(64)
  channelId!: string;

  @ApiProperty({ description: "Rendered message body." })
  @IsString()
  content!: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    description:
      "The `scheduled_at` the `deliveryId` was computed from. Recorded, not re-derived.",
  })
  @IsString()
  scheduledAt!: string;
}

/** Response of `POST /internal/v1/messages/deliver`. */
export class MessageDeliverResponseDto {
  @ApiProperty({ description: "Always true: a failure is an error response." })
  success!: boolean;

  @ApiProperty({ description: "The `deliveryId` of the request." })
  deliveryId!: string;

  @ApiProperty({
    enum: ["sent", "duplicate"],
    description:
      "`duplicate` is not an error: the delivery was already accepted for this id.",
  })
  @IsIn(["sent", "duplicate"])
  status!: "sent" | "duplicate";

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "When the message was sent, or when the first send happened.",
  })
  lastSentTime!: string;
}
