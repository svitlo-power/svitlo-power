import assert from "node:assert/strict";
import { test } from "node:test";
import { MetricsService } from "../src/metrics/metrics.service.js";

function metrics(shadowModeEnabled: boolean): MetricsService {
  return new MetricsService({
    version: "0000.00.00",
    shadowModeEnabled,
    publishEnabled: false,
    capabilities: { messageDelivery: true },
  } as never);
}

/** Value of a single-sample gauge in the exported text, or `undefined`. */
function sample(body: string, name: string): string | undefined {
  const line = body
    .split("\n")
    .find((candidate) => candidate.startsWith(`${name} `));
  return line?.slice(name.length + 1);
}

test("a fresh instance exports no parity sample and no epoch-0 timestamp", async () => {
  const body = await metrics(true).registry.metrics();

  // An unset gauge is exported as `0`, so both shadow gauges have to be seeded
  // explicitly: `0` parity would read as 0% and an epoch-0 timestamp would make
  // `time() - ts` exceed any freshness threshold.
  assert.equal(sample(body, "processing_shadow_parity_rate"), "Nan");
  const lastComparison = Number(
    sample(body, "processing_shadow_last_comparison_timestamp_seconds"),
  );
  assert.ok(
    Math.abs(Date.now() / 1000 - lastComparison) < 60,
    `expected the process start time, got ${lastComparison}`,
  );
});

test("shadow mode off reports the mode gauge as 0 and leaves the timestamp unset", async () => {
  const body = await metrics(false).registry.metrics();

  assert.equal(sample(body, "processing_shadow_mode_enabled"), "0");
  // Nothing is expected to compare, so the freshness rule must not match this
  // instance at all.
  assert.equal(
    sample(body, "processing_shadow_last_comparison_timestamp_seconds"),
    undefined,
  );
  assert.equal(sample(body, "processing_shadow_lease_held"), "0");
});

test("the delivery lease has its own held gauge", async () => {
  // One gauge could not say which fence this replica holds: the snapshot and
  // delivery leases are independent singleton jobs.
  const service = metrics(false);

  assert.equal(
    sample(
      await service.registry.metrics(),
      "processor_capability_message_delivery_lease_held",
    ),
    "0",
  );

  service.setMessageDeliveryLeaseHeld(true);
  const body = await service.registry.metrics();

  assert.equal(
    sample(body, "processor_capability_message_delivery_lease_held"),
    "1",
  );
  // Holding the delivery lease is not holding the snapshot one.
  assert.equal(sample(body, "processing_shadow_lease_held"), "0");
});

test("the ping check lease has its own held gauge", async () => {
  // A third independent fence (#221): a 30s tick must not share the snapshot or
  // delivery gauge, or a held ping lease would read as a stalled snapshot.
  const service = metrics(false);

  assert.equal(
    sample(
      await service.registry.metrics(),
      "processor_capability_ping_check_lease_held",
    ),
    "0",
  );

  service.setPingCheckLeaseHeld(true);
  const body = await service.registry.metrics();

  assert.equal(sample(body, "processor_capability_ping_check_lease_held"), "1");
  assert.equal(sample(body, "processing_shadow_lease_held"), "0");
  assert.equal(
    sample(body, "processor_capability_message_delivery_lease_held"),
    "0",
  );
});

test("the ping check cutover gauge follows its own flag", async () => {
  const owned = new MetricsService({
    version: "0000.00.00",
    shadowModeEnabled: false,
    publishEnabled: false,
    capabilities: { messageDelivery: false, pingCheck: true },
  } as never);
  assert.equal(
    sample(
      await owned.registry.metrics(),
      "processor_capability_ping_check_cutover_status",
    ),
    "1",
  );

  const legacy = new MetricsService({
    version: "0000.00.00",
    shadowModeEnabled: false,
    publishEnabled: false,
    capabilities: { messageDelivery: false, pingCheck: false },
  } as never);
  assert.equal(
    sample(
      await legacy.registry.metrics(),
      "processor_capability_ping_check_cutover_status",
    ),
    "0",
  );
});

test("the ping check records duration, errors and broadcasts", async () => {
  const service = metrics(false);

  service.observePingCheckDuration(0.25);
  service.pingCheckError("exception");
  service.pingCheckBroadcast();
  const body = await service.registry.metrics();

  assert.match(
    body,
    /processor_capability_ping_check_duration_seconds_bucket\{le="0\.5"\} 1/,
  );
  assert.equal(
    sample(
      body,
      'processor_capability_ping_check_errors_total{error_type="exception"}',
    ),
    "1",
  );
  assert.equal(
    sample(body, "processor_capability_ping_check_broadcasts_total"),
    "1",
  );
});

test("the shadow comparison exports no timestamp until one happens", async () => {
  const service = metrics(false);
  const before = await service.registry.metrics();

  // An eager gauge would export `0`, and `time() - 0` exceeds any freshness
  // threshold, so the series must be absent rather than misleading.
  assert.equal(
    sample(
      before,
      "processor_capability_ping_check_shadow_last_timestamp_seconds",
    ),
    undefined,
  );

  service.pingCheckShadow("match");
  service.pingCheckShadowMismatch();
  const body = await service.registry.metrics();

  assert.equal(
    sample(
      body,
      'processor_capability_ping_check_shadow_total{result="match"}',
    ),
    "1",
  );
  assert.equal(
    sample(body, "processor_capability_ping_check_shadow_mismatches_total"),
    "1",
  );
  const last = Number(
    sample(
      body,
      "processor_capability_ping_check_shadow_last_timestamp_seconds",
    ),
  );
  assert.ok(
    Math.abs(Date.now() / 1000 - last) < 60,
    `expected the comparison time, got ${last}`,
  );
});

test("the shadow comparable gauge separates a real comparison from no-baseline", async () => {
  const service = metrics(false);

  service.pingCheckShadow("no-baseline");
  let body = await service.registry.metrics();
  assert.equal(
    sample(body, "processor_capability_ping_check_shadow_comparable"),
    "0",
  );

  service.pingCheckShadow("match");
  body = await service.registry.metrics();
  assert.equal(
    sample(body, "processor_capability_ping_check_shadow_comparable"),
    "1",
  );
});

test("a second instance can record ping check metrics without a registry clash", async () => {
  // `@prometheus-io/client` keeps a module-level registry: an eagerly
  // registered metric cannot be registered twice, so a second MetricsService
  // (tests, or a second app in one process) would throw. The ping check series
  // are created lazily per instance to avoid that.
  const first = metrics(false);
  const second = metrics(false);

  first.observePingCheckDuration(0.1);
  first.pingCheckError("exception");
  first.pingCheckBroadcast();
  second.observePingCheckDuration(0.2);
  second.pingCheckError("exception");
  second.pingCheckBroadcast();

  const body = await second.registry.metrics();
  assert.equal(
    sample(
      body,
      'processor_capability_ping_check_errors_total{error_type="exception"}',
    ),
    "1",
  );
  assert.equal(
    sample(body, "processor_capability_ping_check_broadcasts_total"),
    "1",
  );
});

test("a completed comparison replaces the seeded parity and timestamp", async () => {
  const service = metrics(true);
  const before = Date.now() / 1000;

  service.setShadowParity(0.9999);
  const body = await service.registry.metrics();

  assert.equal(sample(body, "processing_shadow_parity_rate"), "0.9999");
  const lastComparison = Number(
    sample(body, "processing_shadow_last_comparison_timestamp_seconds"),
  );
  assert.ok(lastComparison >= before);
});

test("a skipped comparison leaves parity without a numeric value", async () => {
  const service = metrics(true);
  service.setShadowParity(0.9999);

  service.markShadowParityStale();
  const body = await service.registry.metrics();

  // `0` must keep meaning "0% parity", so a skip cannot be read as a real
  // sample by a future `parity < X` alert.
  assert.equal(sample(body, "processing_shadow_parity_rate"), "Nan");
});

test("the publish gauge reports whether this instance owns the cutover", async () => {
  const shadowOnly = new MetricsService({
    version: "0000.00.00",
    shadowModeEnabled: true,
    publishEnabled: false,
    capabilities: { messageDelivery: true },
  } as never);
  assert.equal(
    sample(await shadowOnly.registry.metrics(), "processing_publish_enabled"),
    "0",
  );

  const publishing = new MetricsService({
    version: "0000.00.00",
    shadowModeEnabled: true,
    publishEnabled: true,
    capabilities: { messageDelivery: false },
  } as never);
  assert.equal(
    sample(await publishing.registry.metrics(), "processing_publish_enabled"),
    "1",
  );
  // The cutover gauge follows the delivery capability, not the publish flag.
  assert.equal(
    sample(
      await publishing.registry.metrics(),
      "processor_capability_message_delivery_cutover_status",
    ),
    "0",
  );
});
