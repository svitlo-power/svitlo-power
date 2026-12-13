import { createHmac, randomBytes } from "node:crypto";

/**
 * Reporter token minting for the user mutations (Phase 6.2b, #218).
 *
 * Mirrors `UsersService.create_reporter_token` in the Python back-end:
 * reporters get a never-expiring HS256 JWT (`sub` = user name,
 * `is_reporter: true`), everyone else gets a random API key. The JWT shape
 * must stay byte-compatible with `shared.utils.jwt_utils.create_access_token`
 * because the back-end verifies it with the same `JWT_SECRET_KEY`.
 */

/** Random API key for non-reporter users (`generate_api_token`, 64 chars). */
export function generateApiToken(length = 64): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes = randomBytes(length);
  let token = "";
  for (let i = 0; i < length; i += 1) {
    token += alphabet[bytes[i] % alphabet.length];
  }
  return token;
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/**
 * Mints the reporter JWT: `{"sub", "type": "access", "iat", "is_reporter"}`
 * with no `exp`, exactly as `create_access_token(..., expires=None, ...)`.
 */
export function createReporterJwt(userName: string, secretKey: string): string {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({
      sub: userName,
      type: "access",
      iat: Math.floor(Date.now() / 1000),
      is_reporter: true,
    }),
  );
  const signature = base64Url(
    createHmac("sha256", secretKey).update(`${header}.${payload}`).digest(),
  );
  return `${header}.${payload}.${signature}`;
}

/** Password-reset token for newly created non-reporter users (3h expiry). */
export function generatePasswordResetToken(): {
  token: string;
  expiresAt: Date;
} {
  return {
    token: randomBytes(48).toString("base64url"),
    expiresAt: new Date(Date.now() + 3 * 60 * 60 * 1000),
  };
}
