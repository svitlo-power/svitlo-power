import {
  Body,
  Controller,
  InternalServerErrorException,
  Post,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { ErrorResponseDto } from "./internal-api.dto.js";
import {
  MessagePreviewRequestDto,
  MessagePreviewResponseDto,
} from "./message-preview.dto.js";
import { MessagePreviewService } from "./message-preview.service.js";

/**
 * Message preview.
 *
 * A 1:1 port of `POST /api/messages/getPreview`
 * (`back-end/app/routes/messages.py`): the same request/response shape, and a
 * render failure is an error response rather than `success: false`, exactly as
 * the legacy route raised a 500 with the captured generator output.
 *
 * Nothing is sent, queued or persisted here. `id` only supplies
 * `last_sent_time`.
 */
@ApiTags("internal-v1")
@ApiBearerAuth("internal-token")
@Controller("internal/v1/messages")
export class MessagePreviewController {
  constructor(private readonly previewService: MessagePreviewService) {}

  @Post("preview")
  @ApiOperation({
    summary:
      "Render a message preview with QuickJS. Never sends, queues or persists.",
  })
  @ApiResponse({ status: 200, type: MessagePreviewResponseDto })
  @ApiResponse({
    status: 500,
    description:
      "Render failure. The body carries the same `Error in '…' template: …` detail the legacy route returned.",
  })
  @ApiResponse({
    status: 401,
    type: ErrorResponseDto,
    description:
      "Missing, wrong or unconfigured internal token. The Processor fails closed.",
  })
  async preview(@Body() request: MessagePreviewRequestDto) {
    try {
      return await this.previewService.preview(request);
    } catch (error) {
      // The legacy route returned 500 with `str(e)` as the detail, so a
      // broken template is reported to the admin rather than hidden.
      throw new InternalServerErrorException((error as Error).message);
    }
  }
}
