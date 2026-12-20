import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import { Request } from "express";

/**
 * Who performed a mutation, as forwarded by the back-end proxy (#218) or
 * derived from an OIDC token by the internal auth guard.
 *
 * The back-end keeps the legacy JWT check and forwards the acting admin's
 * `sub`; OIDC requests have that header replaced by the guard with the
 * verified delegated token's `sub`:
 *
 * - `X-Actor-Sub` — the JWT `sub` claim of the acting admin;
 * - `X-Request-Id` — the back-end request id (the Processing already echoes
 *   this header on its own responses; see `genReqId` in `app.module.ts`).
 *
 * Both are optional on the wire so internal callers without an admin context
 * (none today) still work; the audit row then records an empty actor.
 */
export interface AuditContext {
  actorSub: string;
  requestId: string | null;
}

export const ACTOR_SUB_HEADER = "x-actor-sub";
export const REQUEST_ID_HEADER = "x-request-id";

function headerValue(request: Request, name: string): string | null {
  const value = request.header(name);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 256) : null;
}

/** Reads the forwarded actor/request-id headers from a request. */
export function auditContextFromRequest(request: Request): AuditContext {
  return {
    actorSub: headerValue(request, ACTOR_SUB_HEADER) ?? "",
    requestId: headerValue(request, REQUEST_ID_HEADER),
  };
}

/** `@AuditContext()` parameter decorator for mutation handlers. */
export const AuditContextParam = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuditContext =>
    auditContextFromRequest(context.switchToHttp().getRequest<Request>()),
);
