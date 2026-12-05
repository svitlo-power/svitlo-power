import { createHash } from "node:crypto";

/**
 * Delivery id for one `(message, scheduled tick)` pair.
 *
 * Port of `back-end/app/utils/delivery_id.py`. Both sides must agree on the
 * string that is hashed, because the back-end computes the id for the messages
 * it hands over and the Processor computes it for the ones it renders itself:
 * a drift would make the same tick look like two deliveries.
 *
 * `delivery_id = sha256(template_id|recipient_id|scheduled_at_iso|params_json)[:16]`
 *
 * The fields are joined with an explicit separator: plain concatenation lets
 * the pairs `(ab, c)` and `(a, bc)` hash identically, so two different ticks
 * would share one record and one of them would be dropped as a duplicate.
 */

export const DELIVERY_ID_SEPARATOR = "|";

export const DELIVERY_ID_LENGTH = 16;

/**
 * Renders the tick the way the Python side does.
 *
 * `scheduled_at` is normalised to UTC ISO-8601 with seconds precision, so the
 * same instant expressed in another offset hashes the same, and microseconds
 * are dropped so a tick that is re-derived a moment later is the same tick.
 */
export function scheduledAtIso(scheduledAt: Date): string {
  return scheduledAt.toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

/**
 * Serialises `params` the way `json.dumps(…, sort_keys=True,
 * separators=(",", ":"))` does, so key order cannot change the id.
 */
export function paramsJson(params: Record<string, unknown> = {}): string {
  return JSON.stringify(sortKeys(params));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = sortKeys(record[key]);
  }
  return sorted;
}

/** Returns the 16-hex-char delivery id for one scheduled tick. */
export function computeDeliveryId(
  templateId: string,
  recipientId: string,
  scheduledAt: Date,
  params: Record<string, unknown> = {},
): string {
  const payload = [
    templateId,
    recipientId,
    scheduledAtIso(scheduledAt),
    paramsJson(params),
  ].join(DELIVERY_ID_SEPARATOR);
  return createHash("sha256")
    .update(payload, "utf8")
    .digest("hex")
    .slice(0, DELIVERY_ID_LENGTH);
}
