import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

export const OIDC_JWKS_CACHE_MAX_AGE_MS = 5 * 60 * 1000;
export const APP_BACKEND_OIDC_CLIENT_ID = "app-back-end";
export const APP_BACKEND_PROCESSING_SCOPE = "app-backend:processing";
export const PROCESSING_RESOURCE_URI = "urn:svitlo-power:processing";

export interface OidcAccessTokenVerifierOptions {
  issuer: string;
  audience: string;
  jwksUri: string;
  clientId?: string;
  requireSubject?: boolean;
}

export interface OidcAccessTokenClaims extends JWTPayload {
  sub?: string;
  exp: number;
}

export class InvalidOidcAccessTokenError extends Error {
  constructor(message = "Invalid OIDC access token", options?: ErrorOptions) {
    super(message, options);
    this.name = "InvalidOidcAccessTokenError";
  }
}

export class OidcJwksUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super("Identity JWKS is unavailable", options);
    this.name = "OidcJwksUnavailableError";
  }
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function remoteJwks(jwksUri: string): ReturnType<typeof createRemoteJWKSet> {
  let jwks = jwksCache.get(jwksUri);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(jwksUri), {
      cacheMaxAge: OIDC_JWKS_CACHE_MAX_AGE_MS,
    });
    jwksCache.set(jwksUri, jwks);
  }
  return jwks;
}

/**
 * Creates a reusable RS256 OIDC access-token verifier with a five-minute JWKS cache.
 */
export function createOidcAccessTokenVerifier(
  options: OidcAccessTokenVerifierOptions,
): (token: string) => Promise<OidcAccessTokenClaims> {
  const keys = remoteJwks(options.jwksUri);

  return async (token: string): Promise<OidcAccessTokenClaims> => {
    if (!token.trim()) throw new InvalidOidcAccessTokenError();

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, keys, {
        algorithms: ["RS256"],
        issuer: options.issuer,
        audience: options.audience,
      }));
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (
        error instanceof TypeError ||
        name === "JOSEError" ||
        name === "JWKSTimeout" ||
        (name.startsWith("JWKS") && name !== "JWKSNoMatchingKey")
      ) {
        throw new OidcJwksUnavailableError({ cause: error });
      }
      throw new InvalidOidcAccessTokenError(undefined, { cause: error });
    }

    const hasSubject =
      typeof payload.sub === "string" && payload.sub.length > 0;
    if (
      (options.requireSubject !== false && !hasSubject) ||
      (payload.sub !== undefined && !hasSubject) ||
      typeof payload.exp !== "number" ||
      (options.clientId !== undefined && payload.client_id !== options.clientId)
    ) {
      throw new InvalidOidcAccessTokenError();
    }

    return {
      ...payload,
      ...(hasSubject ? { sub: payload.sub } : {}),
      exp: payload.exp,
    };
  };
}
