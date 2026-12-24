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

/**
 * Phase 6 capability ownership flags.
 *
 * Every service reads the **same shared `.env`**, so each flag is one
 * deployment-wide value with no per-service override. Polarity is deliberately
 * **not** uniform, mirroring the Python jobs exactly:
 *
 * | Flag | Processor takes ownership when |
 * | --- | --- |
 * | `FEATURE_MESSAGE_PREVIEW_PROCESSING` | on (preview is request-driven) |
 * | `FEATURE_ADMIN_CRUD_PROCESSING` | on |
 * | `FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING` | on |
 * | `FEATURE_DEYE_POLLING_PROCESSING` | on |
 * | `FEATURE_PING_CHECK_PROCESSING` | on |
 * | `FEATURE_MESSAGE_DELIVERY_PROCESSING` | on |
 * | `FEATURE_CLEANUP_PROCESSING` | **off** (legacy job is inverted) |
 *
 * Encoding the polarity here rather than deriving it from one convention is the
 * point: a single "flag on means Processor owns it" helper would silently give
 * cleanup two owners.
 */
export interface ProcessingCapabilityFlags {
  messagePreview: boolean;
  adminCrud: boolean;
  /** Yasno outage-schedule fetch (#226). Unset means false: the back-end owns it. */
  outageScheduleFetch: boolean;
  deyePolling: boolean;
  pingCheck: boolean;
  cleanup: boolean;
  messageDelivery: boolean;
}

/**
 * Reads the Phase 6 capability flags with their per-capability polarity.
 *
 * `env` is injected so tests can exercise every combination without mutating
 * `process.env`.
 */
export function readCapabilityFlags(
  env: Record<string, unknown>,
): ProcessingCapabilityFlags {
  const isTrue = (key: string): boolean =>
    String(env[key] ?? "false").toLowerCase() === "true";

  return {
    // Request-driven: the Processor serves preview when the flag is on.
    messagePreview: isTrue("FEATURE_MESSAGE_PREVIEW_PROCESSING"),
    adminCrud: isTrue("FEATURE_ADMIN_CRUD_PROCESSING"),
    // Dedicated flag (#226): unset defaults to false, so the back-end owns
    // the Yasno fetch until it is explicitly handed over.
    outageScheduleFetch: isTrue("FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING"),
    deyePolling: isTrue("FEATURE_DEYE_POLLING_PROCESSING"),
    pingCheck: isTrue("FEATURE_PING_CHECK_PROCESSING"),
    // The back-end sends in-process while this flag is off, so the Processor
    // only takes over once it is on. 6.4 fixes the Python cleanup gate.
    cleanup: isTrue("FEATURE_CLEANUP_PROCESSING"),
    messageDelivery: isTrue("FEATURE_MESSAGE_DELIVERY_PROCESSING"),
  };
}

export interface ProcessingConfiguration {
  version: string;
  port: number;
  metricsPort: number;
  mongoUri: string;
  mongoDatabase: string;
  redisUrl: string;
  /** OIDC issuer expected for delegated administrator access tokens. */
  identityIssuer: string;
  /** Internal URL used to fetch Identity's public JWKS. */
  identityApiUrl: string;
  /** Enables delegated administrator token validation during Phase 7 cutover. */
  adminUiOidcEnabled: boolean;
  /** Enables app-back-end service-token validation during Phase 7.8 cutover. */
  appBackendOidcEnabled: boolean;
  /** Audience required for delegated administrator access tokens. */
  processingAudience: string;
  /** Shared bearer token required by the internal refresh trigger. */
  internalApiToken: string;
  /** Routes user operations through Identity instead of the legacy Mongo DB. */
  usersViaIdentity: boolean;
  /** Routes login-history operations through Identity instead of the legacy Mongo DB. */
  loginHistoryViaIdentity: boolean;
  logLevel: string;
  prettyLogs: boolean;
  /** Enables the shadow snapshot flow (build + compare + shadow writes). */
  shadowModeEnabled: boolean;
  /**
   * Enables publishing to the production snapshot keys (Phase 5 cutover).
   *
   * Requires `shadowModeEnabled`: the build, lease and comparison flow is the
   * same, only the destination namespace changes.
   */
  publishEnabled: boolean;
  /** Interval between scheduled shadow reconciliations. */
  reconciliationIntervalMs: number;
  /** Debounce window that coalesces bursts of refresh requests. */
  refreshCoalesceMs: number;
  /**
   * Maximum tolerated age difference between the production and shadow
   * snapshots. Beyond it the comparison is skipped instead of reporting
   * mismatches caused purely by time skew.
   */
  comparisonMaxSkewSeconds: number;
  deyeReportIntervalSeconds: number;
  deyeAssumedOfflineReports: number;
  /**
   * Timezone the message templates render in, mirroring `BOT_TIMEZONE` in the
   * Python back-end. An unknown value falls back to UTC rather than failing
   * startup, matching `MessageGeneratorService._try_get_timezone`.
   */
  botTimezone: string;
  leaseTtlSeconds: number;
  leaseRenewIntervalSeconds: number;
  /** Days of station/ext/message-delivery history to keep (default 3). */
  statisticKeepDays: number;
  /**
   * Bound on one Telegram `sendMessage` call.
   *
   * A hung channel call must not hold the delivery tick open: the tick renews
   * the delivery lease while it runs, so an unbounded send would also keep a
   * lease alive on an instance that is making no progress.
   */
  telegramTimeoutMs: number;
  /** Key used to decrypt Deye connection credentials at rest. */
  secretKey: string;
  /**
   * Public base URL of the back-end, used to build Telegram webhook URLs
   * (`{base}api/tg/callback/{botId}`) on bot mutations (#218). Mirrors
   * `TG_HOOK_BASE_URL` in the Python back-end; empty when unset, in which
   * case webhook registration is skipped rather than aimed at a wrong host.
   */
  tgHookBaseUrl: string;
  /**
   * HS256 signing key for reporter JWTs minted by the user mutations (#218).
   * Mirrors `JWT_SECRET_KEY` in the Python back-end (same shared `.env`).
   */
  jwtSecretKey: string;
  /** Interval between Deye polling ticks, in milliseconds (default 120s). */
  deyeFetchIntervalMs: number;
  /**
   * Legacy env-configured Deye connection, used only to seed the default
   * `station_connections` row when the collection is empty (#218). Mirrors
   * the `DEYE_*` settings of the Python back-end (same shared `.env`); empty
   * when unset, in which case seeding is skipped.
   */
  deyeBaseUrl: string;
  deyeAppId: string;
  deyeAppSecret: string;
  deyeEmail: string;
  deyePassword: string;
  deyeSyncStationsOnPoll: boolean;
  /**
   * Whether the back-end has handed station-connection writes to the
   * Processing (`FEATURE_STATION_CONNECTIONS_VIA_PROCESSING`, shared
   * `.env`). The startup seeder runs only while this is on, so a rollback
   * (flag off) leaves seeding solely to the back-end and the two processes
   * cannot double-seed an empty collection.
   */
  stationConnectionsViaProcessing: boolean;
  /**
   * Phase 6 capability ownership, with per-capability polarity. See
   * {@link readCapabilityFlags}.
   */
  capabilities: ProcessingCapabilityFlags;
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
  const configuredLogLevel = String(env.PROCESSING_LOG_LEVEL ?? "info");
  if (
    !["trace", "debug", "info", "warn", "error", "fatal", "silent"].includes(
      configuredLogLevel,
    )
  ) {
    throw new Error("PROCESSING_LOG_LEVEL must be a valid Pino level");
  }
  const logLevel = resolveLogLevel(env, configuredLogLevel);
  const result: Record<string, unknown> = {
    ...env,
    PORT: positiveInteger(env, "PORT", 8100),
    METRICS_PORT: positiveInteger(env, "METRICS_PORT", 9095),
    PROCESSING_RECONCILIATION_INTERVAL_SECONDS: positiveInteger(
      env,
      "PROCESSING_RECONCILIATION_INTERVAL_SECONDS",
      300,
    ),
    PROCESSING_REFRESH_COALESCE_MS: positiveInteger(
      env,
      "PROCESSING_REFRESH_COALESCE_MS",
      500,
    ),
    PROCESSING_COMPARISON_MAX_SKEW_SECONDS: positiveInteger(
      env,
      "PROCESSING_COMPARISON_MAX_SKEW_SECONDS",
      120,
    ),
    DEYE_REPORT_INTERVAL: positiveInteger(env, "DEYE_REPORT_INTERVAL", 300),
    DEYE_ASSUMED_OFFLINE_REPORTS: positiveInteger(
      env,
      "DEYE_ASSUMED_OFFLINE_REPORTS",
      2,
    ),
    PROCESSING_LEASE_TTL_SECONDS: positiveInteger(
      env,
      "PROCESSING_LEASE_TTL_SECONDS",
      30,
    ),
    PROCESSING_LEASE_RENEW_INTERVAL_SECONDS: positiveInteger(
      env,
      "PROCESSING_LEASE_RENEW_INTERVAL_SECONDS",
      10,
    ),
    PROCESSING_LOG_LEVEL: logLevel,
    INTERNAL_API_TOKEN: String(env.INTERNAL_API_TOKEN ?? ""),
    FEATURE_ADMIN_UI_OIDC_ENABLED: parseBoolEnv(
      String(env.FEATURE_ADMIN_UI_OIDC_ENABLED ?? ""),
    ),
    APP_BACKEND_OIDC_ENABLED: parseBoolEnv(
      String(env.APP_BACKEND_OIDC_ENABLED ?? ""),
    ),
    BOT_TIMEZONE: String(env.BOT_TIMEZONE ?? "utc"),
    STATISTIC_KEEP_DAYS: positiveInteger(env, "STATISTIC_KEEP_DAYS", 3),
    SECRET_KEY: String(env.SECRET_KEY ?? ""),
  };

  const ttl = Number(result.PROCESSING_LEASE_TTL_SECONDS);
  const renew = Number(result.PROCESSING_LEASE_RENEW_INTERVAL_SECONDS);
  // A renewal interval at or above the TTL means the lease can expire between
  // renewals, so the instance would lose the lease on a normal cycle.
  if (renew >= ttl) {
    throw new Error(
      "PROCESSING_LEASE_RENEW_INTERVAL_SECONDS must be less than PROCESSING_LEASE_TTL_SECONDS",
    );
  }
  // Publishing without shadow mode would mean building without the comparison
  // and lease flow that makes the cutover safe, so the combination is refused
  // at startup instead of silently doing nothing.
  if (
    result.FEATURE_PROCESSING_PUBLISH_ENABLED === "true" &&
    result.FEATURE_PROCESSING_SHADOW_MODE !== "true"
  ) {
    throw new Error(
      "FEATURE_PROCESSING_PUBLISH_ENABLED requires FEATURE_PROCESSING_SHADOW_MODE=true",
    );
  }
  return result;
}

/**
 * Parses a boolean env value with the same truthy set Pydantic accepts for
 * the back-end's bool settings (`true/1/yes/on`, case-insensitive), so a
 * shared `.env` value means the same thing to both services.
 */
export function parseBoolEnv(value: string | undefined): boolean {
  return ["true", "1", "yes", "on"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );
}

export const processingConfig = registerAs(
  "processing",
  (): ProcessingConfiguration => ({
    version: readVersion(),
    port: Number(process.env.PORT ?? 8100),
    metricsPort: Number(process.env.METRICS_PORT ?? 9095),
    mongoUri: process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017",
    mongoDatabase: process.env.MONGO_DB ?? "svitlo-power",
    redisUrl: process.env.REDIS_URI ?? "redis://svitlo-power-rds:6379/0",
    identityIssuer: process.env.IDENTITY_ISSUER ?? "http://127.0.0.1:8200",
    identityApiUrl:
      process.env.IDENTITY_API_URL ??
      process.env.IDENTITY_ISSUER ??
      "http://127.0.0.1:8200",
    adminUiOidcEnabled: parseBoolEnv(process.env.FEATURE_ADMIN_UI_OIDC_ENABLED),
    appBackendOidcEnabled: parseBoolEnv(process.env.APP_BACKEND_OIDC_ENABLED),
    processingAudience:
      process.env.IDENTITY_PROCESSING_AUDIENCE ?? "processing",
    internalApiToken: process.env.INTERNAL_API_TOKEN ?? "",
    usersViaIdentity: parseBoolEnv(process.env.FEATURE_USERS_VIA_IDENTITY),
    loginHistoryViaIdentity: parseBoolEnv(
      process.env.FEATURE_LOGIN_HISTORY_VIA_IDENTITY,
    ),
    logLevel: resolveLogLevel(
      process.env,
      process.env.PROCESSING_LOG_LEVEL ?? "info",
    ),
    prettyLogs:
      process.env.PROCESSING_LOG_PRETTY === "true" &&
      process.env.NODE_ENV !== "production",
    shadowModeEnabled: process.env.FEATURE_PROCESSING_SHADOW_MODE === "true",
    publishEnabled: process.env.FEATURE_PROCESSING_PUBLISH_ENABLED === "true",
    reconciliationIntervalMs:
      Number(process.env.PROCESSING_RECONCILIATION_INTERVAL_SECONDS ?? 300) *
      1000,
    refreshCoalesceMs: Number(
      process.env.PROCESSING_REFRESH_COALESCE_MS ?? 500,
    ),
    comparisonMaxSkewSeconds: Number(
      process.env.PROCESSING_COMPARISON_MAX_SKEW_SECONDS ?? 120,
    ),
    deyeReportIntervalSeconds: Number(process.env.DEYE_REPORT_INTERVAL ?? 300),
    deyeAssumedOfflineReports: Number(
      process.env.DEYE_ASSUMED_OFFLINE_REPORTS ?? 2,
    ),
    botTimezone: process.env.BOT_TIMEZONE ?? "utc",
    leaseTtlSeconds: Number(process.env.PROCESSING_LEASE_TTL_SECONDS ?? 30),
    leaseRenewIntervalSeconds: Number(
      process.env.PROCESSING_LEASE_RENEW_INTERVAL_SECONDS ?? 10,
    ),
    telegramTimeoutMs: Number(process.env.TELEGRAM_TIMEOUT_MS ?? 10_000),
    /** Key used to decrypt Deye connection credentials at rest. */
    secretKey: String(process.env.SECRET_KEY ?? ""),
    tgHookBaseUrl: String(process.env.TG_HOOK_BASE_URL ?? ""),
    jwtSecretKey: String(process.env.JWT_SECRET_KEY ?? ""),
    /** Interval between Deye polling ticks, in milliseconds (default 120s). */
    deyeFetchIntervalMs: Number(process.env.DEYE_FETCH_INTERVAL ?? 120) * 1000,
    deyeBaseUrl: String(process.env.DEYE_BASE_URL ?? ""),
    deyeAppId: String(process.env.DEYE_APP_ID ?? ""),
    deyeAppSecret: String(process.env.DEYE_APP_SECRET ?? ""),
    deyeEmail: String(process.env.DEYE_EMAIL ?? ""),
    deyePassword: String(process.env.DEYE_PASSWORD ?? ""),
    deyeSyncStationsOnPoll: parseBoolEnv(
      process.env.DEYE_SYNC_STATIONS_ON_POLL,
    ),
    stationConnectionsViaProcessing: parseBoolEnv(
      process.env.FEATURE_STATION_CONNECTIONS_VIA_PROCESSING,
    ),
    /** Days of station/ext/message-delivery history to keep (default 3). */
    statisticKeepDays: Number(process.env.STATISTIC_KEEP_DAYS ?? 3),
    capabilities: readCapabilityFlags(process.env),
  }),
);
