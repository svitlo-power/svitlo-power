import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PING_CHECK_INTERVAL_MS,
  PingCheckScheduler,
} from "../src/scheduler/ping-check.scheduler.js";
import type { PingCheckJob } from "../src/ext-device/ping-check.job.js";
import type { MetricsService } from "../src/metrics/metrics.service.js";

/**
 * The ping check scheduler owns the cadence and the error outcome; the job owns
 * the flag and the lease. Splitting the assertions keeps a regression in either
 * from being masked by the other.
 */

function scheduler(options: {
  capability?: boolean;
  fail?: boolean;
  hang?: boolean;
}): {
  instance: PingCheckScheduler;
  executions: Array<[string, string]>;
  errors: string[];
} {
  const executions: Array<[string, string]> = [];
  const errors: string[] = [];

  const job = {
    schedule: (_intervalMs: number, run: () => Promise<unknown>) =>
      setInterval(() => void run(), 5),
    run: async () => {
      if (options.fail) throw new Error("mongo down");
      if (options.hang) return new Promise(() => undefined);
      return {
        considered: 0,
        changed: 0,
        orphaned: 0,
        skipped: false,
        decisions: [],
      };
    },
  } as unknown as PingCheckJob;

  const metrics = {
    jobExecution: (name: string, result: string) => {
      executions.push([name, result]);
    },
    pingCheckError: (type: string) => errors.push(type),
  } as unknown as MetricsService;

  const instance = new PingCheckScheduler(
    {
      capabilities: {
        pingCheck: options.capability === undefined ? true : options.capability,
      },
    } as never,
    job,
    metrics,
  );
  return { instance, executions, errors };
}

test("the cadence matches the legacy 30-second interval", () => {
  assert.equal(PING_CHECK_INTERVAL_MS, 30_000);
});

test("the scheduler stays idle while the flag is off", () => {
  const { instance } = scheduler({ capability: false });

  instance.onApplicationBootstrap();

  // No timer is armed, so nothing can tick on a back-end-owned capability.
  assert.equal(instance.isRunning, false);
});

test("a completed tick records an ok execution", async () => {
  const { instance, executions } = scheduler({});

  await instance.runExclusive();

  assert.deepEqual(executions, [["ping-check", "ok"]]);
});

test("a failed tick records an error and clears the guard", async () => {
  const { instance, executions, errors } = scheduler({ fail: true });

  // The scheduler logs and records rather than propagating, so a failing tick
  // cannot take the timer down with it.
  await instance.runExclusive();

  assert.deepEqual(executions, [["ping-check", "error"]]);
  assert.deepEqual(errors, ["exception"]);
  assert.equal(instance.isRunning, false);
});

test("runExclusive skips a tick while one is still running", async () => {
  const { instance, executions } = scheduler({ hang: true });

  const first = instance.runExclusive();
  await instance.runExclusive();

  assert.equal(instance.isRunning, true);
  assert.deepEqual(executions, []);

  // Nothing to await: the hang is deliberate, so the guard is simply observed.
  void first;
});

test("onModuleDestroy clears the timer", () => {
  const { instance } = scheduler({});

  instance.onApplicationBootstrap();
  instance.onModuleDestroy();

  assert.equal(instance.isRunning, false);
});
