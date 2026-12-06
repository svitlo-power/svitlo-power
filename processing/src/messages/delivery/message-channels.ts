/**
 * Channels a rendered message can be delivered to.
 *
 * Deliberately a closed union rather than a free string: the channel is what
 * selects a {@link MessageSender} implementation, so an unregistered value has
 * to be a type error rather than a runtime surprise.
 */
export type MessageChannel = "telegram";

/**
 * Every channel the Processor can currently deliver to.
 *
 * Push is the next member; adding it here is what makes the registry reject a
 * push target until an implementation exists.
 */
export const MESSAGE_CHANNELS = [
  "telegram",
] as const satisfies readonly MessageChannel[];
