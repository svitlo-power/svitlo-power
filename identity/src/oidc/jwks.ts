import { exportJWK, generateKeyPair } from "jose";
import type { JWKS } from "oidc-provider";

/**
 * Loads the signing JWKS from `IDENTITY_JWKS_JSON`.
 *
 * Production deployments MUST supply persistent signing keys. Outside
 * production (local dev / automated tests), an ephemeral RS256 keypair is
 * generated on startup so the service boots with zero secret setup.
 */
export async function loadJwks(
  jwksJson: string,
  isProduction: boolean,
): Promise<JWKS> {
  const trimmed = jwksJson.trim();
  if (trimmed) {
    const parsed = JSON.parse(trimmed) as JWKS;
    if (!parsed || !Array.isArray(parsed.keys) || parsed.keys.length === 0) {
      throw new Error("IDENTITY_JWKS_JSON must contain a non-empty keys array");
    }
    return parsed;
  }

  if (isProduction) {
    throw new Error("IDENTITY_JWKS_JSON is required in production");
  }

  const { privateKey } = await generateKeyPair("RS256", {
    extractable: true,
    modulusLength: 2048,
  });
  const jwk = await exportJWK(privateKey);
  return {
    keys: [
      {
        ...jwk,
        kid: "svitlo-identity-dev-rs256",
        use: "sig",
        alg: "RS256",
      } as JWKS["keys"][number],
    ],
  };
}
