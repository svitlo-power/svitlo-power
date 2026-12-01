import type { Types } from "mongoose";

/**
 * Relation types mirroring the Beanie models in `shared/python/shared/models`.
 *
 * The Python models distinguish two kinds of cross-collection reference, and
 * they are **not** interchangeable on the wire:
 *
 * | Python | Stored as | Notes |
 * | --- | --- | --- |
 * | `Link[Model]` | DBRef `{ $ref, $id }`, or a bare ObjectId after `fetch_links=True` | Beanie resolves it to a document |
 * | `PydanticObjectId` | bare ObjectId | a plain id, never resolved |
 *
 * Collapsing both into `unknown` loses that distinction, so each field below
 * names its target collection and which shape it uses. The runtime shapes are
 * still handled by `resolveLinkId`, which accepts every spelling the driver can
 * produce; these types make the *intent* explicit at the schema boundary.
 */

/**
 * A Beanie `Link` to `T`'s collection.
 *
 * `collection` is the literal collection name, carried in the type so a reader
 * can see the target without opening the referenced schema. It is a phantom
 * field: it never appears in a document.
 */
export type BeanieLink<T, Collection extends string> = {
  /** Phantom marker; never present at runtime. */
  readonly __collection?: Collection;
  /** The referenced document, when Beanie has resolved the link. */
  readonly __target?: T;
} & LinkValue;

/**
 * A reference Beanie may store or resolve to.
 *
 * A bare `ObjectId` and a DBRef-shaped object are both valid, which is exactly
 * why `resolveLinkId` exists rather than a cast.
 */
export type LinkValue =
  | Types.ObjectId
  | string
  | {
      $ref?: string;
      $id?: Types.ObjectId | string;
      oid?: Types.ObjectId | string;
      _id?: Types.ObjectId | string;
      id?: Types.ObjectId | string;
    }
  | null;

/** A bare `PydanticObjectId` reference: an id that is never resolved. */
export type ObjectIdRef = Types.ObjectId | string;

/** A list of Beanie `Link`s. */
export type BeanieLinkList<T, Collection extends string> = BeanieLink<
  T,
  Collection
>[];

/** A list of bare `PydanticObjectId` references. */
export type ObjectIdRefList = ObjectIdRef[];
