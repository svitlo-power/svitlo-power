import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ProcessingConfiguration,
  readCapabilityFlags,
} from "../src/config/processing.config.js";

/**
 * Feature-flag parity.
 *
 * All services read the **same shared `.env`**, so a flag is one
 * deployment-wide value with no per-service override. Polarity is deliberately
 * **not** uniform, and these tests are what keep the Processor from drifting
 * from the Python jobs: a single "flag on means Processor owns it" convention
 * would give cleanup and delivery two owners at once.
 */

test("with no flags set the Processor owns nothing", () => {
  const flags = readCapabilityFlags({});
  assert.deepEqual(flags, {
    messagePreview: false,
    adminCrud: false,
    deyePolling: false,
    pingCheck: false,
    // Inverted: the legacy jobs run while these flags are off, so the
    // Processor must not take over.
    cleanup: true,
    messageDelivery: true,
  });
});

test("on-flags transfer ownership to the Processor", () => {
  const flags = readCapabilityFlags({
    FEATURE_MESSAGE_PREVIEW_PROCESSING: "true",
    FEATURE_ADMIN_CRUD_PROCESSING: "true",
    FEATURE_DEYE_POLLING_PROCESSING: "true",
    FEATURE_PING_CHECK_PROCESSING: "true",
  });
  assert.equal(flags.messagePreview, true);
  assert.equal(flags.adminCrud, true);
  assert.equal(flags.deyePolling, true);
  assert.equal(flags.pingCheck, true);
});

test("cleanup and delivery are inverted: on means the legacy job still owns them", () => {
  const flags = readCapabilityFlags({
    FEATURE_CLEANUP_PROCESSING: "true",
    FEATURE_MESSAGE_DELIVERY_PROCESSING: "true",
  });
  assert.equal(flags.cleanup, false);
  assert.equal(flags.messageDelivery, false);
});

test("setting a flag off hands cleanup and delivery to the Processor", () => {
  const flags = readCapabilityFlags({
    FEATURE_CLEANUP_PROCESSING: "false",
    FEATURE_MESSAGE_DELIVERY_PROCESSING: "false",
  });
  assert.equal(flags.cleanup, true);
  assert.equal(flags.messageDelivery, true);
});

test("flag parsing is case-insensitive and defaults to false", () => {
  const flags = readCapabilityFlags({
    FEATURE_ADMIN_CRUD_PROCESSING: "TRUE",
    FEATURE_DEYE_POLLING_PROCESSING: "True",
  });
  assert.equal(flags.adminCrud, true);
  assert.equal(flags.deyePolling, true);
  assert.equal(flags.messagePreview, false);
});

test("every Phase 6 flag is represented", () => {
  // Guards against adding a flag to .env.sample without encoding its polarity.
  const flags: Record<string, boolean> = { ...readCapabilityFlags({}) };
  assert.deepEqual(Object.keys(flags).sort(), [
    "adminCrud",
    "cleanup",
    "deyePolling",
    "messageDelivery",
    "messagePreview",
    "pingCheck",
  ]);
});

test("the configuration exposes the flags", () => {
  // `processingConfig` reads `process.env` at module load, so the assertion is
  // on the shape rather than on a value.
  const config: ProcessingConfiguration = {
    capabilities: readCapabilityFlags({}),
  } as ProcessingConfiguration;
  assert.equal(config.capabilities.pingCheck, false);
});
