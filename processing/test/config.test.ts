import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseBoolEnv,
  resolveLogLevel,
  validateEnvironment,
} from "../src/config/processing.config.js";

test("parseBoolEnv accepts the Pydantic truthy set", () => {
  for (const value of [
    "true",
    "True",
    "TRUE",
    "1",
    "yes",
    "Yes",
    "on",
    " on ",
  ]) {
    assert.equal(parseBoolEnv(value), true, value);
  }
  for (const value of ["false", "0", "no", "off", "", "banana"]) {
    assert.equal(parseBoolEnv(value), false, value);
  }
  assert.equal(parseBoolEnv(undefined), false);
});

test("the environment validation applies the documented defaults", () => {
  const validated = validateEnvironment({});
  assert.equal(validated.PORT, "8100");
  assert.equal(validated.METRICS_PORT, "9095");
  assert.equal(validated.PROCESSING_RECONCILIATION_INTERVAL_SECONDS, "300");
  assert.equal(validated.PROCESSING_REFRESH_COALESCE_MS, "500");
  assert.equal(validated.PROCESSING_COMPARISON_MAX_SKEW_SECONDS, "120");
  assert.equal(validated.PROCESSING_LEASE_TTL_SECONDS, "30");
  assert.equal(validated.PROCESSING_LEASE_RENEW_INTERVAL_SECONDS, "10");
  assert.equal(validated.DEYE_REPORT_INTERVAL, "300");
  assert.equal(validated.DEYE_ASSUMED_OFFLINE_REPORTS, "2");
  assert.equal(validated.PROCESSING_LOG_LEVEL, "info");
  assert.equal(validated.APP_BACKEND_OIDC_ENABLED, false);
});

test("the app-back-end OIDC rollout flag accepts the shared boolean values", () => {
  for (const enabled of ["true", "1", "yes", "on"]) {
    assert.equal(
      validateEnvironment({ APP_BACKEND_OIDC_ENABLED: enabled })
        .APP_BACKEND_OIDC_ENABLED,
      true,
    );
  }
});

test("the environment validation rejects invalid values", () => {
  assert.throws(
    () => validateEnvironment({ PORT: "0" }),
    /PORT must be an integer >= 1/,
  );
  assert.throws(
    () => validateEnvironment({ PORT: "abc" }),
    /PORT must be an integer >= 1/,
  );
  assert.throws(
    () => validateEnvironment({ PROCESSING_LOG_LEVEL: "verbose" }),
    /PROCESSING_LOG_LEVEL must be a valid Pino level/,
  );
});

test("the environment validation rejects a renewal interval above the TTL", () => {
  // A renewal at or above the TTL would let the lease expire between renewals.
  assert.throws(
    () =>
      validateEnvironment({
        PROCESSING_LEASE_TTL_SECONDS: "30",
        PROCESSING_LEASE_RENEW_INTERVAL_SECONDS: "30",
      }),
    /PROCESSING_LEASE_RENEW_INTERVAL_SECONDS must be less than/,
  );
  assert.throws(
    () =>
      validateEnvironment({
        PROCESSING_LEASE_TTL_SECONDS: "10",
        PROCESSING_LEASE_RENEW_INTERVAL_SECONDS: "20",
      }),
    /PROCESSING_LEASE_RENEW_INTERVAL_SECONDS must be less than/,
  );
  assert.doesNotThrow(() =>
    validateEnvironment({
      PROCESSING_LEASE_TTL_SECONDS: "30",
      PROCESSING_LEASE_RENEW_INTERVAL_SECONDS: "10",
    }),
  );
});

test("the environment validation keeps valid overrides", () => {
  const validated = validateEnvironment({
    PORT: "9000",
    METRICS_PORT: "9100",
    PROCESSING_LOG_LEVEL: "debug",
    FEATURE_PROCESSING_SHADOW_MODE: "true",
  });
  assert.equal(validated.PORT, "9000");
  assert.equal(validated.METRICS_PORT, "9100");
  assert.equal(validated.PROCESSING_LOG_LEVEL, "debug");
  assert.equal(validated.FEATURE_PROCESSING_SHADOW_MODE, "true");
});

test("publishing is off unless the cutover flag is set", () => {
  assert.equal(
    validateEnvironment({}).FEATURE_PROCESSING_PUBLISH_ENABLED,
    undefined,
  );
  const validated = validateEnvironment({
    FEATURE_PROCESSING_SHADOW_MODE: "true",
    FEATURE_PROCESSING_PUBLISH_ENABLED: "true",
  });
  assert.equal(validated.FEATURE_PROCESSING_PUBLISH_ENABLED, "true");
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
  assert.equal(
    validateEnvironment({
      NODE_ENV: "production",
      PROCESSING_LOG_LEVEL: "info",
    }).PROCESSING_LOG_LEVEL,
    "warn",
  );
  assert.equal(
    validateEnvironment({
      NODE_ENV: "production",
      DEBUG: "true",
      PROCESSING_LOG_LEVEL: "debug",
    }).PROCESSING_LOG_LEVEL,
    "info",
  );
});

test("publishing without shadow mode is refused", () => {
  // Publishing without the shadow flow would skip the comparison and lease
  // behaviour the cutover depends on, so it must fail at startup.
  assert.throws(
    () => validateEnvironment({ FEATURE_PROCESSING_PUBLISH_ENABLED: "true" }),
    /FEATURE_PROCESSING_PUBLISH_ENABLED requires FEATURE_PROCESSING_SHADOW_MODE=true/,
  );
});
