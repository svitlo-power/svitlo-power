import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  AuditLogDocument,
  AuditLogSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";

/** One changed field of an audited mutation (see `audit-changes.ts`). */
export interface AuditFieldChange {
  field: string;
  prev: unknown;
  next: unknown;
  type: string;
}

/** One audit row for an admin mutation (Phase 6.2b, #218). */
export interface AuditLogEntry {
  actorSub: string;
  action: string;
  resource: string;
  resourceId: string;
  timestamp: Date;
  requestId: string | null;
  /** Fields that actually changed; empty for a no-op write. */
  changes: AuditFieldChange[];
}

/**
 * Append-only access to `audit_log`.
 *
 * The Processing writes one row per mutation after the mutation is applied
 * and before the response is acknowledged. A failed write propagates, so the
 * caller fails the request instead of acknowledging an unaudited mutation.
 */
@Injectable()
export class AuditLogRepository {
  constructor(
    @InjectModel("AuditLog")
    private readonly model: Model<AuditLogDocument>,
  ) {}

  async append(entry: AuditLogEntry): Promise<void> {
    await this.model.create({
      actor_sub: entry.actorSub,
      action: entry.action,
      resource: entry.resource,
      resource_id: entry.resourceId,
      timestamp: entry.timestamp,
      request_id: entry.requestId,
      changes: entry.changes,
    } satisfies Omit<AuditLogSchemaClass, "_id">);
  }
}
