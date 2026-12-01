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
