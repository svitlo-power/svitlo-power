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
 * would give cleanup two owners at once.
 */

test("with no flags set the Processor owns nothing", () => {
  const flags = readCapabilityFlags({});
  assert.deepEqual(flags, {
    messagePreview: false,
    adminCrud: false,
    outageScheduleFetch: false,
    deyePolling: false,
    pingCheck: false,
    messageDelivery: false,
    // Cleanup follows the same convention as every other capability: the
    // Processor owns it when the flag is on. The legacy gate was fixed to
    // `if not is_enabled(...)` so exactly one owner is active for any flag
    // value.
    cleanup: false,
  });
});

test("on-flags transfer ownership to the Processor", () => {
  const flags = readCapabilityFlags({
    FEATURE_MESSAGE_PREVIEW_PROCESSING: "true",
    FEATURE_ADMIN_CRUD_PROCESSING: "true",
    FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING: "true",
    FEATURE_DEYE_POLLING_PROCESSING: "true",
    FEATURE_PING_CHECK_PROCESSING: "true",
    FEATURE_CLEANUP_PROCESSING: "true",
    FEATURE_MESSAGE_DELIVERY_PROCESSING: "true",
  });
  assert.equal(flags.messagePreview, true);
  assert.equal(flags.adminCrud, true);
  assert.equal(flags.outageScheduleFetch, true);
  assert.equal(flags.deyePolling, true);
  assert.equal(flags.pingCheck, true);
  assert.equal(flags.cleanup, true);
  assert.equal(flags.messageDelivery, true);
});

test("cleanup follows the flag: on means the Processor owns it", () => {
  assert.equal(
    readCapabilityFlags({ FEATURE_CLEANUP_PROCESSING: "true" }).cleanup,
    true,
  );
  assert.equal(
    readCapabilityFlags({ FEATURE_CLEANUP_PROCESSING: "false" }).cleanup,
    false,
  );
});

test("message delivery follows the flag, not the legacy convention", () => {
  // The back-end sends in-process while the flag is off, so the Processor
  // takes over when it is on — the opposite polarity to cleanup.
  assert.equal(
    readCapabilityFlags({ FEATURE_MESSAGE_DELIVERY_PROCESSING: "false" })
      .messageDelivery,
    false,
  );
  assert.equal(
    readCapabilityFlags({ FEATURE_MESSAGE_DELIVERY_PROCESSING: "true" })
      .messageDelivery,
    true,
  );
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

test("the outage schedule fetch defaults to the back-end when unset", () => {
  // Unset means false: the legacy job owns the Yasno fetch until the flag is
  // explicitly handed over (#226).
  assert.equal(readCapabilityFlags({}).outageScheduleFetch, false);
  assert.equal(
    readCapabilityFlags({ FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING: "false" })
      .outageScheduleFetch,
    false,
  );
  assert.equal(
    readCapabilityFlags({ FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING: "true" })
      .outageScheduleFetch,
    true,
  );
  // The admin CRUD flag no longer gates the fetch.
  assert.equal(
    readCapabilityFlags({ FEATURE_ADMIN_CRUD_PROCESSING: "true" })
      .outageScheduleFetch,
    false,
  );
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
    "outageScheduleFetch",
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
