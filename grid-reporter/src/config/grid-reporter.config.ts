import { readFileSync } from "node:fs";
import { registerAs } from "@nestjs/config";

export const DEFAULT_POLL_INTERVAL = 240;
export const DEFAULT_HTTP_TIMEOUT = 20;
export const DEFAULT_HEALTH_PORT = 8081;
export const DEFAULT_CLIENTS_RELOAD_INTERVAL = 120;

function readVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    return readFileSync("/app/VERSION", "utf8").trim() || "0000.00.00";
  } catch {
    return "0000.00.00";
  }
}

export interface GridReporterConfiguration {
  version: string;
  /** Global polling cadence in seconds (per-client `poll_interval` wins). */
  pollInterval: number;
  /** Fallback Deye base URL when a client entry omits it. */
  deyeBaseUrl: string;
  extDataUrl: string;
  extDataToken: string;
  clientsPath: string;
  statePath: string;
  /** Bound on one Deye or ext-data HTTP call, in seconds. */
  httpTimeout: number;
  /** Port that serves /health, /health/live, /health/ready and /metrics. */
  healthPort: number;
  /** How often clients.json is re-read for additions/removals, in seconds. */
  clientsReloadInterval: number;
  logLevel: string;
  prettyLogs: boolean;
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

export function validateEnvironment(
  env: Record<string, unknown>,
): Record<string, unknown> {
  const configuredLogLevel = String(
    env.GRID_REPORTER_LOG_LEVEL ?? env.LOG_LEVEL ?? "info",
  ).toLowerCase();
  if (
    !PINO_LEVELS.includes(configuredLogLevel as (typeof PINO_LEVELS)[number])
  ) {
    throw new Error("GRID_REPORTER_LOG_LEVEL must be a valid Pino level");
  }
  const logLevel = resolveLogLevel(env, configuredLogLevel);
  return {
    ...env,
    POLL_INTERVAL: positiveInteger(env, "POLL_INTERVAL", DEFAULT_POLL_INTERVAL),
    HTTP_TIMEOUT: positiveInteger(env, "HTTP_TIMEOUT", DEFAULT_HTTP_TIMEOUT),
    HEALTH_PORT: positiveInteger(env, "HEALTH_PORT", DEFAULT_HEALTH_PORT),
    CLIENTS_RELOAD_INTERVAL: positiveInteger(
      env,
      "CLIENTS_RELOAD_INTERVAL",
      DEFAULT_CLIENTS_RELOAD_INTERVAL,
    ),
    CLIENTS_PATH: String(env.CLIENTS_PATH ?? "clients.json"),
    STATE_PATH: String(env.STATE_PATH ?? "state.json"),
    GRID_REPORTER_LOG_LEVEL: logLevel,
  };
}

export const gridReporterConfig = registerAs(
  "gridReporter",
  (): GridReporterConfiguration => ({
    version: readVersion(),
    pollInterval: Number(process.env.POLL_INTERVAL ?? DEFAULT_POLL_INTERVAL),
    deyeBaseUrl: String(process.env.DEYE_BASE_URL ?? ""),
    extDataUrl: String(process.env.EXT_DATA_URL ?? ""),
    extDataToken: String(process.env.EXT_DATA_TOKEN ?? ""),
    clientsPath: String(process.env.CLIENTS_PATH ?? "clients.json"),
    statePath: String(process.env.STATE_PATH ?? "state.json"),
    httpTimeout: Number(process.env.HTTP_TIMEOUT ?? DEFAULT_HTTP_TIMEOUT),
    healthPort: Number(process.env.HEALTH_PORT ?? DEFAULT_HEALTH_PORT),
    clientsReloadInterval: Number(
      process.env.CLIENTS_RELOAD_INTERVAL ?? DEFAULT_CLIENTS_RELOAD_INTERVAL,
    ),
    logLevel: resolveLogLevel(
      process.env,
      String(
        process.env.GRID_REPORTER_LOG_LEVEL ?? process.env.LOG_LEVEL ?? "info",
      ).toLowerCase(),
    ),
    prettyLogs:
      process.env.GRID_REPORTER_LOG_PRETTY === "true" &&
      process.env.NODE_ENV !== "production",
  }),
);
