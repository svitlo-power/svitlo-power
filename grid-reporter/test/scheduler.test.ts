import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientConfig } from "../src/clients/client-config.js";
import {
  PollingScheduler,
  resolvePollInterval,
} from "../src/polling/polling.scheduler.js";

function client(id: string, pollInterval: number | null = null): ClientConfig {
  return {
    clientId: id,
    stationId: 1,
    deye: {
      baseUrl: "http://deye",
      appId: "a",
      appSecret: "s",
      email: "e",
      password: "p",
    },
    pollInterval,
    extDataUrl: "http://ext",
    extDataToken: "tok",
  };
}

const config = {
  pollInterval: 240,
  httpTimeout: 20,
  clientsReloadInterval: 120,
  healthPort: 9099,
  version: "1.0.0",
  deyeBaseUrl: "",
  extDataUrl: "",
  extDataToken: "",
  clientsPath: "clients.json",
  statePath: "state.json",
  logLevel: "info",
  prettyLogs: false,
};

function fakeMetrics() {
  const failures: Array<{ jobId: string; errorType: string }> = [];
  const successes: string[] = [];
  return {
    failures,
    successes,
    service: {
      ensureJob: () => {},
      recordJobSuccess: (jobId: string) => successes.push(jobId),
      recordJobFailure: (jobId: string, errorType: string) =>
        failures.push({ jobId, errorType }),
      observeJobDuration: () => {},
    },
  };
}

test("resolvePollInterval prefers client poll_interval over the global", () => {
  assert.equal(resolvePollInterval(client("a", 60), 240), 60);
  assert.equal(resolvePollInterval(client("a", null), 240), 240);
  assert.equal(resolvePollInterval(client("a", 0), 240), 240);
});

test("scheduler creates per-client jobs with the resolved interval", () => {
  const metrics = fakeMetrics();
  const polling = { pollAndSync: async () => {} };
  const scheduler = new PollingScheduler(
    config as any,
    { reload: () => [client("a", 60), client("b")], list: () => [] } as any,
    polling as any,
    metrics.service as any,
  );
  scheduler.onApplicationBootstrap();
  try {
    const scheduled = scheduler
      .getScheduledClients()
      .sort((x, y) => x.clientId.localeCompare(y.clientId));
    assert.deepEqual(scheduled, [
      { clientId: "a", intervalSeconds: 60 },
      { clientId: "b", intervalSeconds: 240 },
    ]);
  } finally {
    scheduler.onModuleDestroy();
  }
  assert.deepEqual(scheduler.getScheduledClients(), []);
});

test("reconcile adds, removes and restarts changed clients", () => {
  const metrics = fakeMetrics();
  const polling = { pollAndSync: async () => {} };
  const scheduler = new PollingScheduler(
    config as any,
    { reload: () => [], list: () => [] } as any,
    polling as any,
    metrics.service as any,
  );
  try {
    scheduler.reconcile([client("a", 60)]);
    assert.deepEqual(
      scheduler.getScheduledClients().map((entry) => entry.clientId),
      ["a"],
    );

    scheduler.reconcile([client("a", 120), client("b", null)]);
    const scheduled = scheduler
      .getScheduledClients()
      .sort((x, y) => x.clientId.localeCompare(y.clientId));
    assert.deepEqual(scheduled, [
      { clientId: "a", intervalSeconds: 120 },
      { clientId: "b", intervalSeconds: 240 },
    ]);

    scheduler.reconcile([client("b", null)]);
    assert.deepEqual(
      scheduler.getScheduledClients().map((entry) => entry.clientId),
      ["b"],
    );
  } finally {
    scheduler.onModuleDestroy();
  }
});

test("overlapping ticks for one client are skipped, not stacked", async () => {
  const metrics = fakeMetrics();
  let release: (() => void) | null = null;
  const polling = {
    pollAndSync: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  };
  const scheduler = new PollingScheduler(
    config as any,
    { reload: () => [], list: () => [] } as any,
    polling as any,
    metrics.service as any,
  );
  try {
    scheduler.reconcile([client("a", 60)]);
    // reconcile triggered the immediate first tick, which is now in flight.
    await scheduler.tick("a");
    assert.deepEqual(metrics.failures, [
      { jobId: "client_poll_a", errorType: "max_instances" },
    ]);
    assert.equal(metrics.successes.length, 0);
    assert.ok(release !== null);
    (release as () => void)();
  } finally {
    scheduler.onModuleDestroy();
  }
});

test("empty clients list keeps the scheduler healthy with zero jobs", () => {
  const metrics = fakeMetrics();
  const scheduler = new PollingScheduler(
    config as any,
    { reload: () => [], list: () => [] } as any,
    { pollAndSync: async () => {} } as any,
    metrics.service as any,
  );
  scheduler.onApplicationBootstrap();
  try {
    assert.deepEqual(scheduler.getScheduledClients(), []);
  } finally {
    scheduler.onModuleDestroy();
  }
});
