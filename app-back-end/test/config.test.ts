import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appConfig,
  resolveLogLevel,
  validateEnvironment,
} from "../src/config/app.config.js";

/**
 * The BFF must keep reading the dashboard from Redis after the Phase 5 cutover,
 * when the legacy publisher flag is off but Processing publishes. Gating reads
 * on the legacy flag alone would send every client back to the per-request
 * Mongo path.
 */
function withEnv(
  env: Record<string, string | undefined>,
  fn: () => void,
): void {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("reads require the reader flag", () => {
  withEnv(
    {
      FEATURE_APP_BACKEND_DASHBOARD_SNAPSHOT_READS: "false",
      FEATURE_DASHBOARD_SNAPSHOT_PUBLISH: "true",
      FEATURE_PROCESSING_PUBLISH_ENABLED: "false",
      FEATURE_DEYE_POLLING_PROCESSING: "false",
    },
    () => assert.equal(appConfig().snapshotReadsEnabled, false),
  );
});

test("reads stay on after the cutover when Processing publishes", () => {
  withEnv(
    {
      FEATURE_APP_BACKEND_DASHBOARD_SNAPSHOT_READS: "true",
      FEATURE_DASHBOARD_SNAPSHOT_PUBLISH: "false",
      FEATURE_PROCESSING_PUBLISH_ENABLED: "true",
      FEATURE_DEYE_POLLING_PROCESSING: "false",
    },
    () => assert.equal(appConfig().snapshotReadsEnabled, true),
  );
});

test("reads stay on while the legacy producer publishes", () => {
  withEnv(
    {
      FEATURE_APP_BACKEND_DASHBOARD_SNAPSHOT_READS: "true",
      FEATURE_DASHBOARD_SNAPSHOT_PUBLISH: "true",
      FEATURE_PROCESSING_PUBLISH_ENABLED: "false",
      FEATURE_DEYE_POLLING_PROCESSING: "false",
    },
    () => assert.equal(appConfig().snapshotReadsEnabled, true),
  );
});

test("reads are off when no producer publishes", () => {
  withEnv(
    {
      FEATURE_APP_BACKEND_DASHBOARD_SNAPSHOT_READS: "true",
      FEATURE_DASHBOARD_SNAPSHOT_PUBLISH: "false",
      FEATURE_PROCESSING_PUBLISH_ENABLED: "false",
      FEATURE_DEYE_POLLING_PROCESSING: "false",
    },
    () => assert.equal(appConfig().snapshotReadsEnabled, false),
  );
});

test("reads are off while deye polling runs in Processing", () => {
  withEnv(
    {
      FEATURE_APP_BACKEND_DASHBOARD_SNAPSHOT_READS: "true",
      FEATURE_DASHBOARD_SNAPSHOT_PUBLISH: "false",
      FEATURE_PROCESSING_PUBLISH_ENABLED: "true",
      FEATURE_DEYE_POLLING_PROCESSING: "true",
    },
    () => assert.equal(appConfig().snapshotReadsEnabled, false),
  );
});

/**
 * The client defaults to a 60s reconcile interval, which makes
 * `redis_snapshot_age_seconds` ramp 1:1 with wall clock between polls and peak
 * near 120s. The BFF reads a snapshot that is never actually stale, but the
 * gauge stops being a usable freshness signal.
 */
test("the reconcile interval defaults to 15s", () => {
  withEnv(
    { APP_BACKEND_SNAPSHOT_RECONCILIATION_INTERVAL_SECONDS: undefined },
    () => assert.equal(appConfig().snapshotReconciliationIntervalMs, 15_000),
  );
});

test("the reconcile interval is configurable in seconds", () => {
  withEnv({ APP_BACKEND_SNAPSHOT_RECONCILIATION_INTERVAL_SECONDS: "30" }, () =>
    assert.equal(appConfig().snapshotReconciliationIntervalMs, 30_000),
  );
});

test("the Identity client defaults to legacy mode with a bounded token timeout", () => {
  withEnv(
    {
      APP_BACKEND_OIDC_ENABLED: undefined,
      IDENTITY_API_URL: undefined,
      IDENTITY_TOKEN_TIMEOUT_SECONDS: undefined,
    },
    () => {
      const config = appConfig();
      assert.equal(config.appBackendOidcEnabled, false);
      assert.equal(config.identityApiUrl, "http://svitlo-power-identity:8200");
      assert.equal(config.identityTokenTimeoutMs, 5_000);
    },
  );
  assert.equal(validateEnvironment({}).IDENTITY_TOKEN_TIMEOUT_SECONDS, "5");
});

test("OIDC mode requires private app-back-end credentials", () => {
  assert.throws(
    () =>
      validateEnvironment({
        APP_BACKEND_OIDC_ENABLED: "true",
        IDENTITY_APP_BACKEND_CLIENT_SECRET: "",
      }),
    /IDENTITY_APP_BACKEND_CLIENT_SECRET/,
  );
  assert.doesNotThrow(() =>
    validateEnvironment({
      APP_BACKEND_OIDC_ENABLED: "true",
      IDENTITY_APP_BACKEND_CLIENT_SECRET: "private-secret",
    }),
  );
  withEnv(
    {
      APP_BACKEND_OIDC_ENABLED: "on",
      IDENTITY_APP_BACKEND_CLIENT_SECRET: "private-secret",
    },
    () => assert.equal(appConfig().appBackendOidcEnabled, true),
  );
});

test("production clamps the log level to warn unless DEBUG is on", () => {
  // Production floor is warn; DEBUG=true relaxes it to info. Levels at or
  // above the floor, and every non-production level, pass through untouched.
  assert.equal(resolveLogLevel({ NODE_ENV: "production" }, "info"), "warn");
  assert.equal(resolveLogLevel({ NODE_ENV: "production" }, "debug"), "warn");
  assert.equal(
    resolveLogLevel({ NODE_ENV: "production", DEBUG: "true" }, "debug"),
    "info",
  );
  assert.equal(
    resolveLogLevel({ NODE_ENV: "production", DEBUG: "True" }, "info"),
    "info",
  );
  assert.equal(resolveLogLevel({ NODE_ENV: "production" }, "error"), "error");
  assert.equal(resolveLogLevel({}, "debug"), "debug");
  withEnv(
    { NODE_ENV: "production", DEBUG: undefined, APP_LOG_LEVEL: "info" },
    () => assert.equal(appConfig().logLevel, "warn"),
  );
  withEnv(
    { NODE_ENV: "production", DEBUG: "true", APP_LOG_LEVEL: "debug" },
    () => assert.equal(appConfig().logLevel, "info"),
  );
});
