import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { timingSafeEqual } from "node:crypto";
import { Request } from "express";
import {
  APP_BACKEND_OIDC_CLIENT_ID,
  APP_BACKEND_PROCESSING_SCOPE,
  createOidcAccessTokenVerifier,
  InvalidOidcAccessTokenError,
  OidcJwksUnavailableError,
  type OidcAccessTokenClaims,
} from "@svitlo-power/shared-typescript";
import { processingConfig } from "../config/processing.config.js";

/**
 * Paths that must stay reachable without a token.
 *
 * Liveness and readiness are container probes and cannot send credentials; the
 * metrics port is a separate listener and never passes through this guard.
 */
const PUBLIC_PATHS = new Set(["/health/live", "/health/ready"]);
const verifierCache = new Map<
  string,
  ReturnType<typeof createOidcAccessTokenVerifier>
>();

/**
 * Authenticates internal callers with the shared service credential.
 *
 * The refresh trigger makes Processing rebuild and publish a snapshot, so it is
 * a write side effect even in shadow mode. It must not be callable by anything
 * that merely shares the Docker network. OIDC administrator calls additionally
 * require a verified Processing-audience token from the Admin BFF. The
 * app-back-end service token is independently validated and has no user actor.
 */
@Injectable()
export class InternalTokenGuard implements CanActivate {
  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (PUBLIC_PATHS.has(request.path)) return true;

    const expected = this.config.internalApiToken;
    const supplied = bearerToken(request.header("Authorization"));
    if (!supplied) {
      throw new UnauthorizedException("Invalid internal API credentials");
    }

    const expectedBytes = Buffer.from(expected);
    if (expected && safeTokenMatch(expectedBytes, supplied)) return true;

    const internalToken = request.header("X-Internal-Token");
    if (
      expected &&
      internalToken &&
      safeTokenMatch(expectedBytes, internalToken)
    ) {
      if (!this.config.adminUiOidcEnabled) {
        throw new UnauthorizedException("Invalid delegated user token");
      }
      const payload = await this.verifyOidcToken(supplied, "admin-bff", true);
      if (!payload.sub) {
        throw new UnauthorizedException("Invalid delegated user token");
      }
      request.headers["x-actor-sub"] = payload.sub;
      return true;
    }

    if (this.config.appBackendOidcEnabled) {
      const payload = await this.verifyOidcToken(
        supplied,
        APP_BACKEND_OIDC_CLIENT_ID,
        false,
      );
      const scopes =
        typeof payload.scope === "string"
          ? payload.scope.split(/\s+/).filter(Boolean)
          : [];
      if (scopes.length !== 1 || scopes[0] !== APP_BACKEND_PROCESSING_SCOPE) {
        throw new UnauthorizedException("Insufficient service token scope");
      }
      return true;
    }

    if (!expected) {
      throw new UnauthorizedException("Internal API token is not configured");
    }
    throw new UnauthorizedException("Invalid internal API credentials");
  }

  private async verifyOidcToken(
    token: string,
    clientId: string,
    requireSubject: boolean,
  ): Promise<OidcAccessTokenClaims> {
    const issuer = this.config.identityIssuer;
    const jwksBaseUrl = this.config.identityApiUrl.replace(/\/+$/, "");
    if (!issuer || !jwksBaseUrl || !this.config.processingAudience) {
      throw new ServiceUnavailableException(
        "Identity OIDC validation is not configured",
      );
    }

    const jwksUri = `${jwksBaseUrl}/.well-known/jwks.json`;
    const verifierKey = `${issuer}|${this.config.processingAudience}|${jwksUri}|${clientId}|${requireSubject}`;
    let verifyToken = verifierCache.get(verifierKey);
    if (!verifyToken) {
      verifyToken = createOidcAccessTokenVerifier({
        issuer,
        audience: this.config.processingAudience,
        jwksUri,
        clientId,
        requireSubject,
      });
      verifierCache.set(verifierKey, verifyToken);
    }

    let payload: OidcAccessTokenClaims;
    try {
      payload = await verifyToken(token);
    } catch (error) {
      if (error instanceof OidcJwksUnavailableError) {
        throw new ServiceUnavailableException("Identity JWKS is unavailable");
      }
      if (!(error instanceof InvalidOidcAccessTokenError)) throw error;
      throw new UnauthorizedException("Invalid OIDC access token");
    }

    return payload;
  }
}

function bearerToken(value: string | undefined): string | null {
  if (!value?.startsWith("Bearer ")) return null;
  const token = value.slice("Bearer ".length);
  return token.length > 0 ? token : null;
}

function safeTokenMatch(expected: Buffer, supplied: string): boolean {
  const suppliedBytes = Buffer.from(supplied);
  return (
    expected.length === suppliedBytes.length &&
    timingSafeEqual(expected, suppliedBytes)
  );
}
