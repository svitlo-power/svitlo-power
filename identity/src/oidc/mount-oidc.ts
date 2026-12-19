import type { NestExpressApplication } from "@nestjs/platform-express";
import { json, urlencoded, type RequestHandler } from "express";
import type { OidcService } from "./oidc.service.js";

/**
 * Attaches the `oidc-provider` Express callback while leaving NestJS routes
 * (`/health/*`, `/interaction/*`) untouched.
 */
export function mountOidcMiddleware(
  app: NestExpressApplication,
  oidc: OidcService,
): void {
  const expressApp = app.getHttpAdapter().getInstance();
  // Parse bodies only on routes that Nest owns; leave OIDC bodies untouched.
  expressApp.use("/interaction", urlencoded({ extended: false }));
  expressApp.use("/internal/v1", json({ limit: "1mb" }));
  const oidcCallback = oidc.callback();
  const skipPrefixes = ["/health", "/interaction", "/internal/v1"];

  const handler: RequestHandler = (req, res, next) => {
    const path = (req.url ?? "/").split("?")[0];
    if (
      skipPrefixes.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      )
    ) {
      next();
      return;
    }
    oidcCallback(req, res);
  };

  expressApp.use(handler);
}
