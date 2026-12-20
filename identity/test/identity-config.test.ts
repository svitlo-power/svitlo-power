import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveLogLevel,
  validateEnvironment,
} from "../src/config/identity.config.js";

describe("identity.config", () => {
  it("floors log level to warn in production when DEBUG is off", () => {
    assert.equal(resolveLogLevel({ NODE_ENV: "production" }, "debug"), "warn");
    assert.equal(resolveLogLevel({ NODE_ENV: "production" }, "info"), "warn");
    assert.equal(resolveLogLevel({ NODE_ENV: "production" }, "error"), "error");
  });

  it("relaxes production log floor to info when DEBUG=true", () => {
    assert.equal(
      resolveLogLevel({ NODE_ENV: "production", DEBUG: "true" }, "debug"),
      "info",
    );
    assert.equal(
      resolveLogLevel({ NODE_ENV: "production", DEBUG: "true" }, "info"),
      "info",
    );
    assert.equal(
      resolveLogLevel({ NODE_ENV: "production", DEBUG: "true" }, "warn"),
      "warn",
    );
  });

  it("keeps configured log level untouched outside production", () => {
    assert.equal(
      resolveLogLevel({ NODE_ENV: "development" }, "debug"),
      "debug",
    );
    assert.equal(resolveLogLevel({}, "trace"), "trace");
  });

  it("applies default ports and token TTLs", () => {
    const validated = validateEnvironment({});
    assert.equal(validated.PORT, "8200");
    assert.equal(validated.METRICS_PORT, "9094");
    assert.equal(validated.IDENTITY_ACCESS_TOKEN_TTL_SECONDS, "300");
    assert.equal(validated.IDENTITY_REFRESH_TOKEN_TTL_SECONDS, "1209600");
    assert.equal(validated.IDENTITY_ID_TOKEN_TTL_SECONDS, "3600");
  });

  it("rejects invalid log level and non-positive ports", () => {
    assert.throws(
      () => validateEnvironment({ IDENTITY_LOG_LEVEL: "verbose" }),
      /IDENTITY_LOG_LEVEL/,
    );
    assert.throws(() => validateEnvironment({ PORT: "0" }), /PORT/);
    assert.throws(
      () => validateEnvironment({ METRICS_PORT: "-1" }),
      /METRICS_PORT/,
    );
  });

  it("requires critical secrets in production", () => {
    assert.throws(
      () => validateEnvironment({ NODE_ENV: "production" }),
      /IDENTITY_MONGO_URI/,
    );
    assert.throws(
      () =>
        validateEnvironment({
          NODE_ENV: "production",
          IDENTITY_MONGO_URI: "mongodb://mongo/svitlo_power_identity",
        }),
      /IDENTITY_COOKIE_KEYS/,
    );
    assert.throws(
      () =>
        validateEnvironment({
          NODE_ENV: "production",
          IDENTITY_MONGO_URI: "mongodb://mongo/svitlo_power_identity",
          IDENTITY_COOKIE_KEYS: "k1",
          IDENTITY_JWKS_JSON: '{"keys":[]}',
          IDENTITY_ADMIN_BFF_CLIENT_SECRET: "s1",
        }),
      /IDENTITY_PROCESSING_CLIENT_SECRET/,
    );
    assert.throws(
      () =>
        validateEnvironment({
          NODE_ENV: "production",
          IDENTITY_MONGO_URI: "mongodb://mongo/svitlo_power_identity",
          IDENTITY_COOKIE_KEYS: "k1",
          IDENTITY_JWKS_JSON: '{"keys":[]}',
          IDENTITY_ADMIN_BFF_CLIENT_SECRET: "s1",
          IDENTITY_PROCESSING_CLIENT_SECRET: "s2",
        }),
      /IDENTITY_APP_BACKEND_CLIENT_SECRET/,
    );
    assert.throws(
      () =>
        validateEnvironment({
          NODE_ENV: "production",
          IDENTITY_MONGO_URI: "mongodb://mongo/svitlo_power_identity",
          IDENTITY_COOKIE_KEYS: "k1",
          IDENTITY_JWKS_JSON: '{"keys":[]}',
          IDENTITY_ADMIN_BFF_CLIENT_SECRET: "s1",
          IDENTITY_PROCESSING_CLIENT_SECRET: "s2",
          IDENTITY_APP_BACKEND_CLIENT_SECRET: "s3",
        }),
      /INTERNAL_API_TOKEN/,
    );
    assert.throws(
      () =>
        validateEnvironment({
          NODE_ENV: "production",
          IDENTITY_MONGO_URI: "mongodb://mongo/svitlo_power_identity",
          IDENTITY_COOKIE_KEYS: "k1",
          IDENTITY_JWKS_JSON: '{"keys":[]}',
          IDENTITY_ADMIN_BFF_CLIENT_SECRET: "s1",
          IDENTITY_PROCESSING_CLIENT_SECRET: "s2",
          IDENTITY_APP_BACKEND_CLIENT_SECRET: "s3",
          INTERNAL_API_TOKEN: "internal",
        }),
      /JWT_SECRET_KEY/,
    );
  });
});
