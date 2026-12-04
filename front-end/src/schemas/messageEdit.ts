import * as v from "valibot";
import { objectIdSchema } from "./base";
import { AVAILABLE_LANGUAGES } from "../i18n";

export const messageEditSchema = v.object({
  id: v.nullish(objectIdSchema),
  name: v.pipe(v.string(), v.minLength(1, "Name is required")),
  enabled: v.boolean(),
  channelId: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, "Channel is required"),
  ),
  channelName: v.nullish(v.string()),
  templateMacros: v.nullish(v.string()),
  messageTemplate: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, "Message template is required"),
  ),
  shouldSendTemplate: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, "Should Send template is required"),
  ),
  timeoutTemplate: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, "Timeout template is required"),
  ),
  stations: v.pipe(
    v.array(objectIdSchema),
    v.minLength(1, "At least one station should be specified"),
  ),
  botId: v.pipe(objectIdSchema, v.trim(), v.nonEmpty("Bot is required")),
  language: v.picklist(AVAILABLE_LANGUAGES),
  /**
   * Phase 6.1 delivery gate. Optional on input because a legacy message
   * document has no such field; `true` means the Processing service owns the
   * message.
   *
   * On save the back-end recomputes this from an error-free Processor preview
   * (`_evaluate_migrated`), so the value sent here is advisory only.
   */
  migrated: v.optional(v.boolean(), false),
});

export type MessageEdit = v.InferInput<typeof messageEditSchema>;
