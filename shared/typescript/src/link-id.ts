import { isObjectId } from "./object-id.js";
import { Types } from "mongoose";

/**
 * Extracts the ObjectId from a Beanie `Link` value.
 *
 * Beanie stores links in two shapes, and both must resolve to the referenced
 * `_id`:
 *
 * - a bare `ObjectId`
 * - a BSON `DBRef`, which the Node driver exposes as
 *   `{ collection, oid, db, fields }` — note `oid`, not `$id`
 *
 * The `$ref`/`$id` pair only appears after a `JSON.stringify` round trip, so
 * all three spellings are handled.
 */
export function resolveLinkId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return isObjectId(value) ? value : null;
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    // `oid` is the live DBRef field; `$id`/`_id`/`id` cover the serialized
    // form and hand-built references.
    const nested = record.oid ?? record.$id ?? record._id ?? record.id;
    if (nested === undefined || nested === null) return null;
    return resolveLinkId(nested);
  }
  return null;
}

/**
 * Resolves a Beanie `Link` list, dropping entries that are not references.
 *
 * Repositories use this instead of mapping `resolveLinkId` inline so the
 * "unresolvable link is skipped, not fatal" rule is stated once.
 */
export function resolveLinkIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => resolveLinkId(entry))
    .filter((id): id is string => id !== null);
}
