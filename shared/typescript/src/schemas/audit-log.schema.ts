import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Audit trail for admin mutations (`audit_log` collection, Phase 6.2b #218).
 *
 * Written by the Processing on every mutation it owns, after the mutation is
 * applied and before the response is acknowledged: a failed audit write fails
 * the request, so a mutation is never acknowledged without its audit row.
 * Rows written during a cutover stay in the collection after a rollback.
 */
@Schema({ collection: "audit_log", versionKey: false, strict: false })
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
}

export const AuditLogSchema = SchemaFactory.createForClass(AuditLogSchemaClass);

AuditLogSchema.index({ timestamp: -1 });
AuditLogSchema.index({ resource: 1, resource_id: 1, timestamp: -1 });

export type AuditLogDocument = HydratedDocument<AuditLogSchemaClass>;
