import type { NestExpressApplication } from "@nestjs/platform-express";
import { urlencoded, type RequestHandler } from "express";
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
  // Only parse form bodies for the interaction UI; leave /token untouched for oidc-provider.
  expressApp.use("/interaction", urlencoded({ extended: false }));
  const oidcCallback = oidc.callback();
  const skipPrefixes = ["/health", "/interaction"];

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
