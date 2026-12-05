import { Injectable } from "@nestjs/common";
import type { GeneratorMessage } from "../messages/generator/service.js";
import { MessageRenderService } from "../messages/delivery/message-render.service.js";
import type { MessagePreviewRequestDto } from "./message-preview.dto.js";

/**
 * Serves the admin message preview.
 *
 * Replaces `POST /api/messages/getPreview`
 * (`back-end/app/routes/messages.py`) with the same request/response shape. The
 * legacy route was request-driven, so this is a straight port: nothing is
 * queued, sent or persisted, and `id` is read only to recover `last_sent_time`.
 *
 * Rendering itself lives in {@link MessageRenderService}, which the delivery
 * job shares, so preview and delivery cannot drift.
 */
@Injectable()
export class MessagePreviewService {
  constructor(private readonly render: MessageRenderService) {}

  async preview(request: MessagePreviewRequestDto): Promise<{
    success: boolean;
    message: string;
    shouldSend: boolean;
    timeout: number;
    nextSendTime: string;
    data: Record<string, unknown> | null;
  }> {
    const [stations, lastSentTime] = await Promise.all([
      this.render.stationsFor(request.stations),
      this.render.lastSentTime(request.id),
    ]);

    const candidate: GeneratorMessage = {
      name: request.name,
      messageTemplate: request.messageTemplate,
      shouldSendTemplate: request.shouldSendTemplate ?? null,
      timeoutTemplate: request.timeoutTemplate,
      templateMacros: request.templateMacros ?? null,
      stations,
      lastSentTime,
      language: request.language,
    };

    // `force` and `include_data` mirror the legacy route, which always asked
    // for the data so the admin UI could show it.
    const item = await this.render.render(candidate, true, true);

    return {
      success: true,
      message: item.message,
      shouldSend: item.shouldSend,
      timeout: item.timeout,
      nextSendTime: item.nextSendTime.toISOString(),
      data: item.data,
    };
  }
}
