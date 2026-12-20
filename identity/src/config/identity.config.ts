import { readFileSync } from "node:fs";
import { registerAs } from "@nestjs/config";

function readVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    return readFileSync("/app/VERSION", "utf8").trim() || "0000.00.00";
  } catch {
    return "0000.00.00";
  }
}

const PINO_LEVELS = [
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
  "silent",
] as const;

/**
 * Production log floor: `warn` minimum, relaxed to `info` when the shared
 * `DEBUG` flag is on. Mirrors `processing/src/config/processing.config.ts`.
 */
export function resolveLogLevel(
  env: Record<string, unknown>,
  configured: string,
): string {
  if (env.NODE_ENV !== "production") return configured;
  const floor =
    String(env.DEBUG ?? "").toLowerCase() === "true" ? "info" : "warn";
  const configuredIndex = PINO_LEVELS.indexOf(
    configured as (typeof PINO_LEVELS)[number],
  );
  const floorIndex = PINO_LEVELS.indexOf(floor);
  return configuredIndex >= 0 && configuredIndex < floorIndex
    ? floor
    : configured;
}

function positiveInteger(
  env: Record<string, unknown>,
  key: string,
  fallback: number,
): string {
  const parsed = Number(env[key] ?? fallback);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${key} must be an integer >= 1`);
  }
  return String(parsed);
}

function parseCsv(value: string | undefined, fallback: string[]): string[] {
  if (!value || !value.trim()) return fallback;
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export interface IdentityConfiguration {
  version: string;
  port: number;
  metricsPort: number;
  mongoUri: string;
  mongoDatabase: string;
  issuer: string;
  logLevel: string;
  prettyLogs: boolean;
  cookieKeys: string[];
  /** Optional JSON-serialized JWKS containing RS256 private signing keys. */
  jwksJson: string;
  /** Registered OIDC clients. */
  adminUiRedirectUris: string[];
  adminUiPostLogoutRedirectUris: string[];
  /** Redirect URIs for the admin BFF OIDC client (authorization code flow). */
  adminBffRedirectUris: string[];
  /** Post-logout redirect URIs for the admin BFF OIDC client. */
  adminBffPostLogoutRedirectUris: string[];
  adminBffClientSecret: string;
  processingClientSecret: string;
  appBffClientSecret: string;
  processingAudience: string;
  /** Shared secret required by internal service-to-service routes. */
  internalApiToken: string;
  /** Shared HS256 secret used to mint legacy-compatible reporter JWTs. */
  jwtSecretKey: string;
  /** Short-lived access token TTL for exchanged/service tokens (seconds). */
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  idTokenTtlSeconds: number;
  /** True when NODE_ENV === "production". */
  isProduction: boolean;
}

export function validateEnvironment(
  env: Record<string, unknown>,
): Record<string, unknown> {
  const configuredLogLevel = String(env.IDENTITY_LOG_LEVEL ?? "info");
  if (
    !PINO_LEVELS.includes(configuredLogLevel as (typeof PINO_LEVELS)[number])
  ) {
    throw new Error("IDENTITY_LOG_LEVEL must be a valid Pino level");
  }
  const logLevel = resolveLogLevel(env, configuredLogLevel);

  const isProduction = env.NODE_ENV === "production";
  if (isProduction) {
    if (!String(env.IDENTITY_MONGO_URI ?? "").trim()) {
      throw new Error("IDENTITY_MONGO_URI is required in production");
    }
    if (!String(env.IDENTITY_COOKIE_KEYS ?? "").trim()) {
      throw new Error("IDENTITY_COOKIE_KEYS is required in production");
    }
    if (!String(env.IDENTITY_JWKS_JSON ?? "").trim()) {
      throw new Error("IDENTITY_JWKS_JSON is required in production");
    }
    if (!String(env.IDENTITY_ADMIN_BFF_CLIENT_SECRET ?? "").trim()) {
      throw new Error(
        "IDENTITY_ADMIN_BFF_CLIENT_SECRET is required in production",
      );
    }
    if (!String(env.IDENTITY_PROCESSING_CLIENT_SECRET ?? "").trim()) {
      throw new Error(
        "IDENTITY_PROCESSING_CLIENT_SECRET is required in production",
      );
    }
    if (!String(env.IDENTITY_APP_BFF_CLIENT_SECRET ?? "").trim()) {
      throw new Error(
        "IDENTITY_APP_BFF_CLIENT_SECRET is required in production",
      );
    }
    if (!String(env.INTERNAL_API_TOKEN ?? "").trim()) {
      throw new Error("INTERNAL_API_TOKEN is required in production");
    }
    if (!String(env.JWT_SECRET_KEY ?? "").trim()) {
      throw new Error("JWT_SECRET_KEY is required in production");
    }
  }

  return {
    ...env,
    PORT: positiveInteger(env, "PORT", 8200),
    METRICS_PORT: positiveInteger(env, "METRICS_PORT", 9094),
    IDENTITY_LOG_LEVEL: logLevel,
    IDENTITY_ACCESS_TOKEN_TTL_SECONDS: positiveInteger(
      env,
      "IDENTITY_ACCESS_TOKEN_TTL_SECONDS",
      300,
    ),
    IDENTITY_REFRESH_TOKEN_TTL_SECONDS: positiveInteger(
      env,
      "IDENTITY_REFRESH_TOKEN_TTL_SECONDS",
      1209600,
    ),
    IDENTITY_ID_TOKEN_TTL_SECONDS: positiveInteger(
      env,
      "IDENTITY_ID_TOKEN_TTL_SECONDS",
      3600,
    ),
  };
}

export const identityConfig = registerAs(
  "identity",
  (): IdentityConfiguration => {
    const port = Number(process.env.PORT ?? 8200);
    return {
      version: readVersion(),
      port,
      metricsPort: Number(process.env.METRICS_PORT ?? 9094),
      mongoUri:
        process.env.IDENTITY_MONGO_URI ??
        "mongodb://127.0.0.1:27017/svitlo_power_identity",
      mongoDatabase: process.env.IDENTITY_MONGO_DB ?? "svitlo_power_identity",
      issuer: process.env.IDENTITY_ISSUER ?? `http://127.0.0.1:${port}`,
      logLevel: resolveLogLevel(
        process.env,
        process.env.IDENTITY_LOG_LEVEL ?? "info",
      ),
      prettyLogs:
        process.env.IDENTITY_LOG_PRETTY === "true" &&
        process.env.NODE_ENV !== "production",
      cookieKeys: parseCsv(process.env.IDENTITY_COOKIE_KEYS, [
        "dev-insecure-cookie-key-change-me",
      ]),
      jwksJson: String(process.env.IDENTITY_JWKS_JSON ?? ""),
      adminUiRedirectUris: parseCsv(
        process.env.IDENTITY_ADMIN_UI_REDIRECT_URIS,
        ["http://localhost:5173/callback", "http://localhost:5006/callback"],
      ),
      adminUiPostLogoutRedirectUris: parseCsv(
        process.env.IDENTITY_ADMIN_UI_POST_LOGOUT_REDIRECT_URIS,
        ["http://localhost:5173/", "http://localhost:5006/"],
      ),
      adminBffRedirectUris: parseCsv(
        process.env.IDENTITY_ADMIN_BFF_REDIRECT_URIS,
        ["http://localhost:5006/api/auth/oidc/callback"],
      ),
      adminBffPostLogoutRedirectUris: parseCsv(
        process.env.IDENTITY_ADMIN_BFF_POST_LOGOUT_REDIRECT_URIS,
        ["http://localhost:5006/"],
      ),
      adminBffClientSecret:
        process.env.IDENTITY_ADMIN_BFF_CLIENT_SECRET ??
        "dev-admin-bff-secret-change-me",
      processingClientSecret:
        process.env.IDENTITY_PROCESSING_CLIENT_SECRET ??
        "dev-processing-secret-change-me",
      appBffClientSecret:
        process.env.IDENTITY_APP_BFF_CLIENT_SECRET ??
        "dev-app-bff-secret-change-me",
      processingAudience:
        process.env.IDENTITY_PROCESSING_AUDIENCE ?? "processing",
      internalApiToken: process.env.INTERNAL_API_TOKEN ?? "",
      jwtSecretKey: process.env.JWT_SECRET_KEY ?? "",
      accessTokenTtlSeconds: Number(
        process.env.IDENTITY_ACCESS_TOKEN_TTL_SECONDS ?? 300,
      ),
      refreshTokenTtlSeconds: Number(
        process.env.IDENTITY_REFRESH_TOKEN_TTL_SECONDS ?? 1209600,
      ),
      idTokenTtlSeconds: Number(
        process.env.IDENTITY_ID_TOKEN_TTL_SECONDS ?? 3600,
      ),
      isProduction: process.env.NODE_ENV === "production",
    };
  },
);
