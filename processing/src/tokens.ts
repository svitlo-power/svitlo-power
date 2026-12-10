export const PROCESSING = Symbol("PROCESSING");
export const REDIS_READER = Symbol("REDIS_READER");
export const REDIS_WRITER = Symbol("REDIS_WRITER");
/**
 * Dedicated client for the snapshot refresh subscription.
 *
 * A Redis client in subscriber mode can only run `SUBSCRIBE`/`UNSUBSCRIBE`, so
 * it cannot share the reader or writer connection.
 */
export const REDIS_SUBSCRIBER = Symbol("REDIS_SUBSCRIBER");
export const PROCESSING_LEASE = Symbol("PROCESSING_LEASE");
/**
 * Lease fencing the message delivery tick.
 *
 * A separate fence from {@link PROCESSING_LEASE}: delivery must not block
 * snapshot builds, and a snapshot rebuild must not delay delivery (#227).
 */
export const MESSAGE_DELIVERY_LEASE = Symbol("MESSAGE_DELIVERY_LEASE");
/**
 * Lease fencing the ext-device ping check.
 *
 * A third independent fence: the ping tick is a 30s singleton job that must not
 * block snapshot builds or message delivery (#221).
 */
export const PING_CHECK_LEASE = Symbol("PING_CHECK_LEASE");
/**
 * Lease fencing the retention cleanup job.
 *
 * A fourth independent fence: the daily cleanup is a singleton job that must
 * not block snapshot builds, message delivery, or the ping check (#220).
 */
export const CLEANUP_LEASE = Symbol("CLEANUP_LEASE");
/**
 * Lease fencing the Deye polling tick.
 *
 * A fifth independent fence: the Deye polling tick is a singleton job that
 * must not block snapshot builds, message delivery, the ping check, or
 * cleanup (#219).
 */
export const DEYE_POLLING_LEASE = Symbol("DEYE_POLLING_LEASE");
/**
 * Lease fencing the outage schedule fetch tick.
 *
 * A sixth independent fence: the 5-minute Yasno fetch must not block snapshot
 * builds, message delivery, the ping check, cleanup, or Deye polling (#226).
 */
export const OUTAGE_SCHEDULE_LEASE = Symbol("OUTAGE_SCHEDULE_LEASE");
export const SNAPSHOT_BUILDER = Symbol("SNAPSHOT_BUILDER");
export const SHADOW_COMPARATOR = Symbol("SHADOW_COMPARATOR");
/**
 * The publisher the processing flow writes through.
 *
 * Exactly one is active, chosen from `FEATURE_PROCESSING_PUBLISH_ENABLED` by
 * the module factory — never from whether a provider was injected. Both
 * publishers satisfy {@link SnapshotPublisherLike}, so the service writes to
 * the shadow namespace before the cutover and to the production keys after it.
 */
export const ACTIVE_PUBLISHER = Symbol("ACTIVE_PUBLISHER");
/**
 * Every {@link MessageSender} the Processor can deliver through.
 *
 * A multi-provider token resolved by the module, so adding a channel (push) is
 * one entry in that array rather than a change to the delivery path.
 */
export const MESSAGE_SENDERS = Symbol("MESSAGE_SENDERS");
