import type { KoaContextWithOIDC, Provider } from "oidc-provider";
import { errors } from "oidc-provider";
import { importJWK, jwtVerify, type JWK } from "jose";
import type { IdentityConfiguration } from "../config/identity.config.js";
import type { MetricsService } from "../metrics/metrics.service.js";
import {
  ACCESS_TOKEN_TYPE,
  PROCESSING_RESOURCE_URI,
  TOKEN_EXCHANGE_GRANT_TYPE,
} from "./clients.js";

export const TOKEN_EXCHANGE_PARAMETERS = [
  "subject_token",
  "subject_token_type",
  "requested_token_type",
  "audience",
  "scope",
  "resource",
] as const;

export interface TokenExchangeDeps {
  config: IdentityConfiguration;
  metrics: MetricsService;
  getPublicJwks: () => Promise<{ keys: JWK[] }>;
  isAccountActive: (accountId: string) => Promise<boolean>;
}

/**
 * Registers the RFC 8693 OAuth 2.0 Token Exchange grant on the OIDC provider.
 *
 * Exchanges a user access token (opaque or JWT issued by this provider) for a
 * short-lived JWT access token scoped to the `processing` resource audience.
 */
export function registerTokenExchangeGrant(
  provider: Provider,
  deps: TokenExchangeDeps,
): void {
  const { config, metrics, getPublicJwks, isAccountActive } = deps;

  provider.registerGrantType(
    TOKEN_EXCHANGE_GRANT_TYPE,
    async (ctx: KoaContextWithOIDC) => {
      try {
        const params = ctx.oidc.params ?? {};
        const subjectToken =
          typeof params.subject_token === "string" ? params.subject_token : "";
        const subjectTokenType =
          typeof params.subject_token_type === "string"
            ? params.subject_token_type
            : "";
        const requestedTokenType =
          typeof params.requested_token_type === "string"
            ? params.requested_token_type
            : ACCESS_TOKEN_TYPE;
        const audience =
          typeof params.audience === "string"
            ? params.audience
            : typeof params.resource === "string"
              ? params.resource
              : "";
        const requestedScope =
          typeof params.scope === "string" && params.scope.trim()
            ? params.scope.trim()
            : "domain:read domain:write";

        if (!subjectToken) {
          throw new errors.InvalidRequest("missing required subject_token");
        }
        if (subjectTokenType !== ACCESS_TOKEN_TYPE) {
          throw new errors.InvalidRequest(
            `subject_token_type must be ${ACCESS_TOKEN_TYPE}`,
          );
        }
        if (requestedTokenType !== ACCESS_TOKEN_TYPE) {
          throw new errors.InvalidRequest(
            `requested_token_type must be ${ACCESS_TOKEN_TYPE}`,
          );
        }
        if (
          audience !== config.processingAudience &&
          audience !== PROCESSING_RESOURCE_URI
        ) {
          throw new errors.InvalidTarget(
            `unsupported audience: expected "${config.processingAudience}"`,
          );
        }

        const resolved = await resolveSubjectToken(
          ctx.oidc.provider,
          subjectToken,
          config.issuer,
          config.processingAudience,
          getPublicJwks,
        );
        if (
          !resolved ||
          !resolved.accountId ||
          !(await isAccountActive(resolved.accountId))
        ) {
          throw new errors.InvalidGrant("subject_token is invalid or expired");
        }

        const client = ctx.oidc.client;
        if (!client) {
          throw new errors.InvalidClient("client authentication required");
        }

        const grant = new ctx.oidc.provider.Grant({
          accountId: resolved.accountId,
          clientId: client.clientId,
        });
        grant.addResourceScope(PROCESSING_RESOURCE_URI, requestedScope);
        const grantId = await grant.save();

        const exchanged = new ctx.oidc.provider.AccessToken({
          accountId: resolved.accountId,
          client,
          grantId,
          gty: TOKEN_EXCHANGE_GRANT_TYPE,
          scope: requestedScope,
          aud: config.processingAudience,
          expiresWithSession: false,
          resourceServer: {
            audience: config.processingAudience,
            scope: "domain:read domain:write openid profile email",
            accessTokenTTL: config.accessTokenTtlSeconds,
            accessTokenFormat: "jwt",
            jwt: {
              sign: { alg: "RS256" },
            },
          } as any,
        });

        const accessToken = await exchanged.save();
        metrics.recordTokenExchange("success");
        metrics.recordTokenIssued(TOKEN_EXCHANGE_GRANT_TYPE, "success");

        ctx.body = {
          access_token: accessToken,
          issued_token_type: ACCESS_TOKEN_TYPE,
          token_type: "Bearer",
          expires_in: exchanged.expiration,
          scope: requestedScope,
        };
      } catch (err) {
        metrics.recordTokenExchange("error");
        metrics.recordTokenIssued(TOKEN_EXCHANGE_GRANT_TYPE, "error");
        throw err;
      }
    },
    [...TOKEN_EXCHANGE_PARAMETERS],
    [],
  );
}

async function resolveSubjectToken(
  provider: Provider,
  token: string,
  issuer: string,
  audience: string,
  getPublicJwks: () => Promise<{ keys: JWK[] }>,
): Promise<{ accountId: string; scope?: string } | null> {
  // 1. Opaque access token issued by oidc-provider
  const opaque = await provider.AccessToken.find(token);
  if (opaque && opaque.accountId) {
    return {
      accountId: opaque.accountId,
      scope: opaque.scope,
    };
  }

  // 2. JWT access token signed by this provider's JWKS
  try {
    const jwks = await getPublicJwks();
    for (const jwk of jwks.keys) {
      try {
        const key = await importJWK(jwk, (jwk.alg as string) || "RS256");
        const { payload } = await jwtVerify(token, key, { issuer, audience });
        if (
          typeof payload.sub === "string" &&
          payload.sub.length > 0 &&
          typeof payload.client_id === "string" &&
          typeof payload.exp === "number"
        ) {
          return {
            accountId: payload.sub,
            scope:
              typeof payload.scope === "string" ? payload.scope : undefined,
          };
        }
      } catch {
        // Try next key in JWKS
      }
    }
  } catch {
    return null;
  }

  return null;
}
