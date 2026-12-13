import { Injectable, Logger } from "@nestjs/common";
import { AuditLogRepository } from "../database/repositories/audit-log.repository.js";
import type { AuditContext } from "./audit-context.js";

/**
 * Runs one admin mutation and audits it (Phase 6.2b, #218).
 *
 * Ordering is deliberate: the mutation is applied first, then the audit row
 * is written, then the result is returned. A failed audit write therefore
 * fails the request even though the write landed — the caller must never
 * acknowledge an unaudited mutation, and the admin UI surfaces the failure
 * instead of believing the change was recorded. Retrying the request is
 * safe for the idempotent verbs (PUT/PATCH/DELETE); a retried POST may
 * create a second document, which is why the back-end client never retries
 * writes on its own.
 *
 * Bulk operations audit one row per affected resource id under a single
 * {@link run} call (see the settings bulk mutation).
 */
@Injectable()
export class AdminMutationService {
  private readonly logger = new Logger(AdminMutationService.name);

  constructor(private readonly auditLog: AuditLogRepository) {}

  /**
   * Applies `mutate`, then appends one audit row per id in `resourceIds`.
   *
   * `mutate` returns the affected ids (or the caller passes them explicitly
   * when they are known up front, e.g. a delete by id). An empty id list
   * audits nothing: a no-op mutation (unknown id handled by the caller as a
   * 404 before this point) must not fabricate an audit row.
   */
  async run<T>(
    context: AuditContext,
    action: string,
    resource: string,
    mutate: () => Promise<T>,
    resourceIds: string[] | ((result: T) => string[]),
  ): Promise<T> {
    const result = await mutate();
    const ids =
      typeof resourceIds === "function"
        ? (resourceIds as (result: T) => string[])(result)
        : resourceIds;
    const timestamp = new Date();
    for (const resourceId of ids) {
      try {
        await this.auditLog.append({
          actorSub: context.actorSub,
          action,
          resource,
          resourceId,
          timestamp,
          requestId: context.requestId,
        });
      } catch (error) {
        this.logger.error(
          `Audit write failed for ${action} ${resource}/${resourceId} ` +
            `(actor=${context.actorSub || "-"}): ${(error as Error).message}`,
        );
        throw error;
      }
    }
    return result;
  }
}
