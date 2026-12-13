import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * One changed field of an audited mutation.
 *
 * `prev`/`next` hold the values before and after (`null` when the field was
 * absent), and `type` the data type of the new value — stored because the
 * audit trail is the only place a historical value survives, so a reader
 * must be able to tell `1` from `"1"` without the document. Secret fields
 * carry the literal `"changed"` marker instead of values.
 */
export interface AuditFieldChange {
  field: string;
  prev: unknown;
  next: unknown;
  type: string;
}

/**
 * Audit trail for admin mutations (`audit_log` collection, Phase 6.2b #218).
 *
 * Written by the Processing on every mutation it owns, after the mutation is
 * applied and before the response is acknowledged: a failed audit write fails
 * the request, so a mutation is never acknowledged without its audit row.
 * Rows written during a cutover stay in the collection after a rollback.
 *
 * The collection is a MongoDB **timeseries** collection: `timestamp` is the
 * time field and `resource`/`resource_id` the meta fields, so per-resource
 * history is one indexed range scan. Only fields that actually changed are
 * recorded, in `changes`.
 */
@Schema({
  collection: "audit_log",
  versionKey: false,
  strict: false,
  timeseries: {
    timeField: "timestamp",
    metaField: "resource",
    granularity: "seconds",
  },
})
export class AuditLogSchemaClass {
  /** Acting admin `sub` from the back-end JWT claims, forwarded on the proxy call. */
  actor_sub!: string;
  /** Mutation verb, e.g. `create`, `update`, `delete`, `set_state`. */
  action!: string;
  /** Resource name, e.g. `building`, `station`, `setting`. */
  resource!: string;
  /** Id of the mutated document (setting key / topic key for keyed resources). */
  resource_id!: string;
  timestamp!: Date;
  /** Correlation id forwarded from the back-end request, when present. */
  request_id?: string | null;
  /** Fields that actually changed, each with prev/next values and data type. */
  changes?: AuditFieldChange[] | null;
}

export const AuditLogSchema = SchemaFactory.createForClass(AuditLogSchemaClass);

export type AuditLogDocument = HydratedDocument<AuditLogSchemaClass>;
