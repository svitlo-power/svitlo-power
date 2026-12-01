import { isObjectId } from "./object-id.js";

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
 *
 * This module is exported from the package root, so it must not import
 * `mongoose` at runtime: `mongoose` is an *optional* peer of this package, and
 * consumers such as `app-back-end` do not install it. An `instanceof` check
 * against `Types.ObjectId` would therefore throw `ERR_MODULE_NOT_FOUND` on
 * import. The check is structural instead, which also works when the value
 * crosses a `bson`/`mongoose` copy boundary where `instanceof` fails.
 */
export function resolveLinkId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return isObjectId(value) ? value : null;
  if (isObjectIdLike(value)) return value.toHexString();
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

/** An ObjectId from any `bson` copy, recognised without importing `mongoose`. */
interface ObjectIdLike {
  toHexString(): string;
}

function isObjectIdLike(value: unknown): value is ObjectIdLike {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record._bsontype === "ObjectId" && typeof record.toHexString === "function"
  );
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
