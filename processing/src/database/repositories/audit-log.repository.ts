import { Injectable, Logger } from "@nestjs/common";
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
 *
 * The connection runs with `autoCreate: false` (the collections belong to
 * the Python back-end), so Mongoose never creates `audit_log` — and the
 * first insert would implicitly create a *plain* collection, losing the
 * timeseries layout the schema declares. `ensureCollection` therefore
 * creates it explicitly as timeseries before the first insert; an existing
 * collection is left untouched but verified — a non-timeseries `audit_log`
 * logs a warning instead of silently keeping the wrong layout forever.
 */
@Injectable()
export class AuditLogRepository {
  private readonly logger = new Logger(AuditLogRepository.name);
  private collectionEnsured = false;

  constructor(
    @InjectModel("AuditLog")
    private readonly model: Model<AuditLogDocument>,
  ) {}

  async append(entry: AuditLogEntry): Promise<void> {
    await this.ensureCollection();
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

  private async ensureCollection(): Promise<void> {
    if (this.collectionEnsured) return;
    try {
      await this.model.db.createCollection("audit_log", {
        timeseries: {
          timeField: "timestamp",
          metaField: "resource",
          granularity: "seconds",
        },
      });
    } catch (error) {
      // NamespaceExists: the collection is already there (created by an
      // earlier boot or by hand) — keep it as it is, but verify it really
      // is the timeseries collection the schema declares. A plain
      // collection here (implicitly created by an insert before this
      // guard existed, or created by hand) would silently lose timeseries
      // layout and retention forever.
      if ((error as { code?: number }).code !== 48) throw error;
      await this.warnIfNotTimeseries();
    }
    this.collectionEnsured = true;
  }

  private async warnIfNotTimeseries(): Promise<void> {
    // The native driver Db (Mongoose's listCollections drops `options`).
    const nativeDb = this.model.db.db as unknown as {
      listCollections: (filter: { name: string }) => {
        toArray: () => Promise<Array<{ options?: { timeseries?: unknown } }>>;
      };
    };
    const collections = await nativeDb
      .listCollections({ name: "audit_log" })
      .toArray();
    const options = collections[0]?.options;
    if (!options?.timeseries) {
      this.logger.warn(
        "audit_log exists but is not a timeseries collection; " +
          "audit rows will be stored in a plain collection. Drop and " +
          "recreate it as timeseries (see AuditLogRepository) to restore " +
          "the intended layout.",
      );
    }
  }
}
