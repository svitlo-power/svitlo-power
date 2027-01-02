import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resolveLogLevel,
  validateEnvironment,
} from "../src/config/grid-reporter.config.js";

test("the environment validation applies the documented defaults", () => {
  const validated = validateEnvironment({});
  assert.equal(validated.POLL_INTERVAL, "240");
  assert.equal(validated.HTTP_TIMEOUT, "20");
  assert.equal(validated.HEALTH_PORT, "8081");
  assert.equal(validated.CLIENTS_RELOAD_INTERVAL, "120");
  assert.equal(validated.CLIENTS_PATH, "clients.json");
  assert.equal(validated.STATE_PATH, "state.json");
  assert.equal(validated.GRID_REPORTER_LOG_LEVEL, "info");
});

test("the environment validation rejects invalid values", () => {
  assert.throws(
    () => validateEnvironment({ POLL_INTERVAL: "abc" }),
    /POLL_INTERVAL must be an integer >= 1/,
  );
  assert.throws(
    () => validateEnvironment({ HTTP_TIMEOUT: "0" }),
    /HTTP_TIMEOUT must be an integer >= 1/,
  );
  assert.throws(
    () => validateEnvironment({ HEALTH_PORT: "-1" }),
    /HEALTH_PORT must be an integer >= 1/,
  );
  assert.throws(
    () => validateEnvironment({ GRID_REPORTER_LOG_LEVEL: "verbose" }),
    /GRID_REPORTER_LOG_LEVEL must be a valid Pino level/,
  );
});

test("the environment validation keeps valid overrides", () => {
  const validated = validateEnvironment({
    POLL_INTERVAL: "60",
    HTTP_TIMEOUT: "5",
    HEALTH_PORT: "9099",
    CLIENTS_PATH: "/app/clients.json",
    STATE_PATH: "/app/state.json",
    GRID_REPORTER_LOG_LEVEL: "DEBUG",
  });
  assert.equal(validated.POLL_INTERVAL, "60");
  assert.equal(validated.HTTP_TIMEOUT, "5");
  assert.equal(validated.HEALTH_PORT, "9099");
  assert.equal(validated.CLIENTS_PATH, "/app/clients.json");
  assert.equal(validated.STATE_PATH, "/app/state.json");
  assert.equal(validated.GRID_REPORTER_LOG_LEVEL, "debug");
});

test("the legacy LOG_LEVEL is accepted as a fallback", () => {
  const validated = validateEnvironment({ LOG_LEVEL: "INFO" });
  assert.equal(validated.GRID_REPORTER_LOG_LEVEL, "info");
});

test("production clamps the log level to warn unless DEBUG is on", () => {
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
      GRID_REPORTER_LOG_LEVEL: "info",
    }).GRID_REPORTER_LOG_LEVEL,
    "warn",
  );
  assert.equal(
    validateEnvironment({
      NODE_ENV: "production",
      DEBUG: "true",
      GRID_REPORTER_LOG_LEVEL: "debug",
    }).GRID_REPORTER_LOG_LEVEL,
    "info",
  );
});
