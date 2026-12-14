import { resolveLinkId, resolveLinkIds } from "@svitlo-power/shared-typescript";
import { Types } from "mongoose";

export { resolveLinkId, resolveLinkIds };

/**
 * Shape of a lean Mongoose document with its `_id` still attached.
 *
 * `_id` is `Types.ObjectId` rather than `unknown` so it can be passed back into
 * `deleteOne`/`updateOne` filters without a cast.
 */
export type LeanDocument<T> = T & { _id: Types.ObjectId };

/** Normalises a lean document `_id` to the string the legacy API returns. */
export function documentId(document: { _id: unknown }): string {
  return String(document._id);
}

/**
 * Narrows an arbitrary `_id` (a string from the wire, or an ObjectId from a
 * lean document) to the `Types.ObjectId` Mongoose query filters expect.
 */
export function toObjectId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  return Types.ObjectId.createFromHexString(String(value));
}

/**
 * A Beanie `Link` reference in stored (DBRef) shape.
 *
 * Beanie stores `Link[Model]` fields as `{$ref, $id}` and only resolves
 * that shape on `fetch_links=True` reads — a bare ObjectId comes back as an
 * unresolved `Link` whose `.id` raises. Writing the DBRef shape keeps the
 * Python rollback path working for rows written during the cutover.
 * `resolveLinkId` accepts both shapes on read.
 */
export function toLinkRef(
  collection: string,
  id: string,
): { $ref: string; $id: Types.ObjectId } {
  return { $ref: collection, $id: toObjectId(id) };
}

/**
 * Query fragment matching a Link field stored in any accepted shape (bare
 * ObjectId, DBRef `$id`, or legacy `oid`), for a given field name.
 */
export function linkMatch(field: string, id: string): Record<string, unknown> {
  const oid = toObjectId(id);
  return {
    $or: [
      { [field]: oid },
      { [`${field}.$id`]: oid },
      { [`${field}.oid`]: oid },
    ],
  };
}
