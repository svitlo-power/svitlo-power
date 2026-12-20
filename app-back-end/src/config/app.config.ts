import { readFileSync } from "node:fs";
import { registerAs } from "@nestjs/config";

/**
 * The back-end bounds each domain call with INTERNAL_API_TIMEOUT_SECONDS; the
 * client waits a little longer so the upstream's own 504 reaches us first.
 */
const INTERNAL_API_TIMEOUT_MARGIN_MS = 2_000;

function readVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    return readFileSync("/app/VERSION", "utf8").trim() || "0000.00.00";
  } catch {
    return "0000.00.00";
  }
}

export interface AppConfiguration {
  version: string;
  port: number;
  metricsPort: number;
  trustProxyHops: number;
  appAccessToken: string;
  appBackendOidcEnabled: boolean;
  internalApiUrl: string;
  internalApiToken: string;
  internalApiTimeoutMs: number;
  identityApiUrl: string;
  identityAppBackendClientSecret: string;
  identityTokenTimeoutMs: number;
  redisUrl: string;
  snapshotRefreshUrl: string;
  snapshotStaleThresholdSeconds: number;
  /**
   * How often the BFF re-reads the snapshot from Redis.
   *
   * The client defaults to 60s, which makes `redis_snapshot_age_seconds` ramp
   * 1:1 with wall clock between polls and peak near 120s. The data is never
   * stale — every reconcile adopts the newer snapshot — but the gauge stops
   * being a useful freshness signal.
   */
  snapshotReconciliationIntervalMs: number;
  snapshotReadsEnabled: boolean;
  apiDocsEnabled: boolean;
  logLevel: string;
  prettyLogs: boolean;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  rateLimitBlockMs: number;
}

function integerSetting(
  env: Record<string, unknown>,
  key: string,
  fallback: number,
  minimum: number,
): string {
  const parsed = Number(env[key] ?? fallback);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${key} must be an integer >= ${minimum}`);
  }
  return String(parsed);
}

const positiveInteger = (
  env: Record<string, unknown>,
  key: string,
  fallback: number,
) => integerSetting(env, key, fallback, 1);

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
 * `DEBUG` flag is on. Verbose levels in production flood Loki and the local
 * json-file logs, so anything below the floor is clamped up. Non-production
 * environments keep the configured level untouched.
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

export function validateEnvironment(
  env: Record<string, unknown>,
): Record<string, unknown> {
  const configuredLogLevel = String(env.APP_LOG_LEVEL ?? "info");
  if (
    !["trace", "debug", "info", "warn", "error", "fatal", "silent"].includes(
      configuredLogLevel,
    )
  ) {
    throw new Error("APP_LOG_LEVEL must be a valid Pino level");
  }
  const logLevel = resolveLogLevel(env, configuredLogLevel);
  const appBackendOidcEnabled = ["true", "1", "yes", "on"].includes(
    String(env.APP_BACKEND_OIDC_ENABLED ?? "")
      .trim()
      .toLowerCase(),
  );
  if (
    appBackendOidcEnabled &&
    !String(env.IDENTITY_APP_BACKEND_CLIENT_SECRET ?? "").trim()
  ) {
    throw new Error(
      "IDENTITY_APP_BACKEND_CLIENT_SECRET is required when APP_BACKEND_OIDC_ENABLED is true",
    );
  }
  if (
    appBackendOidcEnabled &&
    !String(env.IDENTITY_API_URL ?? "http://svitlo-power-identity:8200").trim()
  ) {
    throw new Error(
      "IDENTITY_API_URL is required when APP_BACKEND_OIDC_ENABLED is true",
    );
  }
  return {
    ...env,
    PORT: positiveInteger(env, "PORT", 8000),
    METRICS_PORT: positiveInteger(env, "METRICS_PORT", 9097),
    TRUST_PROXY_HOPS: integerSetting(env, "TRUST_PROXY_HOPS", 1, 0),
    INTERNAL_API_TIMEOUT_SECONDS: positiveInteger(
      env,
      "INTERNAL_API_TIMEOUT_SECONDS",
      10,
    ),
    IDENTITY_TOKEN_TIMEOUT_SECONDS: positiveInteger(
      env,
      "IDENTITY_TOKEN_TIMEOUT_SECONDS",
      5,
    ),
    APP_BACKEND_REDIS_DASHBOARD_STALE_THRESHOLD_SECONDS: positiveInteger(
      env,
      "APP_BACKEND_REDIS_DASHBOARD_STALE_THRESHOLD_SECONDS",
      300,
    ),
    APP_BACKEND_SNAPSHOT_RECONCILIATION_INTERVAL_SECONDS: positiveInteger(
      env,
      "APP_BACKEND_SNAPSHOT_RECONCILIATION_INTERVAL_SECONDS",
      15,
    ),
    APP_RATE_LIMIT_WINDOW_MS: positiveInteger(
      env,
      "APP_RATE_LIMIT_WINDOW_MS",
      60_000,
    ),
    APP_RATE_LIMIT_MAX: positiveInteger(env, "APP_RATE_LIMIT_MAX", 120),
    APP_RATE_LIMIT_BLOCK_MS: positiveInteger(
      env,
      "APP_RATE_LIMIT_BLOCK_MS",
      60_000,
    ),
    APP_LOG_LEVEL: logLevel,
  };
}

export const appConfig = registerAs("app", (): AppConfiguration => ({
  version: readVersion(),
  port: Number(process.env.PORT ?? 8000),
  metricsPort: Number(process.env.METRICS_PORT ?? 9097),
  trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 1),
  appAccessToken: process.env.APP_ACCESS_TOKEN ?? "",
  appBackendOidcEnabled: ["true", "1", "yes", "on"].includes(
    String(process.env.APP_BACKEND_OIDC_ENABLED ?? "")
      .trim()
      .toLowerCase(),
  ),
  internalApiUrl:
    process.env.INTERNAL_API_URL ??
    "http://svitlo-power-processing:8100/internal/v1",
  internalApiToken: process.env.INTERNAL_API_TOKEN ?? "",
  internalApiTimeoutMs:
    Number(process.env.INTERNAL_API_TIMEOUT_SECONDS ?? 10) * 1000 +
    INTERNAL_API_TIMEOUT_MARGIN_MS,
  identityApiUrl:
    process.env.IDENTITY_API_URL ?? "http://svitlo-power-identity:8200",
  identityAppBackendClientSecret:
    process.env.IDENTITY_APP_BACKEND_CLIENT_SECRET ?? "",
  identityTokenTimeoutMs:
    Number(process.env.IDENTITY_TOKEN_TIMEOUT_SECONDS ?? 5) * 1000,
  redisUrl: process.env.REDIS_URI ?? "redis://svitlo-power-rds:6379/0",
  snapshotRefreshUrl:
    process.env.APP_BACKEND_SNAPSHOT_REFRESH_URL ??
    "http://svitlo-power-processing:8100/internal/v1/snapshots/refresh",
  snapshotStaleThresholdSeconds: Number(
    process.env.APP_BACKEND_REDIS_DASHBOARD_STALE_THRESHOLD_SECONDS ?? 300,
  ),
  snapshotReconciliationIntervalMs:
    Number(
      positiveInteger(
        process.env,
        "APP_BACKEND_SNAPSHOT_RECONCILIATION_INTERVAL_SECONDS",
        15,
      ),
    ) * 1_000,
  snapshotReadsEnabled:
    process.env.FEATURE_APP_BACKEND_DASHBOARD_SNAPSHOT_READS === "true" &&
    // A snapshot producer exists once either the legacy back-end or Processing
    // publishes. Gating on the legacy flag alone would turn reads off at the
    // Phase 5 cutover, sending every client back to the per-request Mongo path.
    (process.env.FEATURE_DASHBOARD_SNAPSHOT_PUBLISH === "true" ||
      process.env.FEATURE_PROCESSING_PUBLISH_ENABLED === "true") &&
    process.env.FEATURE_DEYE_POLLING_PROCESSING !== "true",
  apiDocsEnabled:
    process.env.API_DOCS_ENABLED === "true" &&
    process.env.NODE_ENV !== "production",
  logLevel: resolveLogLevel(process.env, process.env.APP_LOG_LEVEL ?? "info"),
  prettyLogs:
    process.env.APP_LOG_PRETTY === "true" &&
    process.env.NODE_ENV !== "production",
  rateLimitWindowMs: Number(process.env.APP_RATE_LIMIT_WINDOW_MS ?? 60_000),
  rateLimitMax: Number(process.env.APP_RATE_LIMIT_MAX ?? 120),
  rateLimitBlockMs: Number(process.env.APP_RATE_LIMIT_BLOCK_MS ?? 60_000),
}));
