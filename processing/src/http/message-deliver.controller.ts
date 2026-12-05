import { BadGatewayException, Body, Controller, Post } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { ErrorResponseDto } from "./internal-api.dto.js";
import {
  MessageDeliverRequestDto,
  MessageDeliverResponseDto,
} from "./message-deliver.dto.js";
import {
  MessageDeliveryService,
  TelegramDeliveryError,
} from "../messages/delivery/message-delivery.service.js";
import { MessageSendError } from "../messages/delivery/message-sender.js";

/**
 * Message delivery.
 *
 * The back-end renders with the legacy Jinja2 generator and posts the result
 * here; the Processor owns the send and the dedup record. Nothing is rendered
 * on this path, so preview (6.1) and delivery cannot diverge.
 *
 * A duplicate is **not** an error — it answers `200` with
 * `status: duplicate`. An upstream Telegram failure is a `502` carrying the
 * Telegram status, which the back-end logs and retries on the next tick.
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1/messages")
export class MessageDeliverController {
  constructor(private readonly deliverService: MessageDeliveryService) {}

  @Post("deliver")
  @ApiOperation({
    summary:
      "Send an already-rendered message once. Idempotent per `deliveryId`.",
  })
  @ApiResponse({ status: 200, type: MessageDeliverResponseDto })
  @ApiResponse({
    status: 502,
    type: ErrorResponseDto,
    description:
      "Upstream Telegram failure. The body carries the Telegram status; the delivery is retried on the next tick.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong or unconfigured internal token. The Processor fails closed.",
  })
  async deliver(@Body() request: MessageDeliverRequestDto) {
    try {
      return await this.deliverService.deliver(request);
    } catch (error) {
      if (error instanceof TelegramDeliveryError) {
        throw new BadGatewayException({
          message: error.message,
          error: "Bad Gateway",
          statusCode: 502,
          deliveryId: error.deliveryId,
          channel: "telegram",
          upstreamStatus: upstreamStatus(error),
        });
      }
      throw error;
    }
  }
}

/**
 * The upstream status a failure carries, where the channel has one.
 *
 * `MessageSendError` is what the senders raise, so its `status` is the number
 * the body has to keep; a failure without one reports `0`, which is what a
 * network failure already means.
 */
function upstreamStatus(error: TelegramDeliveryError): number {
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause instanceof MessageSendError) return cause.status;
  return 0;
}
