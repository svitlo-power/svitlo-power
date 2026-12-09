import assert from "node:assert/strict";
import { test } from "node:test";
import { DeyePollingScheduler } from "../src/scheduler/deye-polling.scheduler.js";
import type { DeyePollingJob } from "../src/scheduler/jobs/deye-polling.job.js";
import type { MetricsService } from "../src/metrics/metrics.service.js";

/**
 * The Deye polling scheduler owns the cadence and the error outcome; the job
 * owns the flag and the lease. Splitting the assertions keeps a regression in
 * either from being masked by the other.
 */

function scheduler(options: { capability?: boolean; fail?: boolean }): {
  instance: DeyePollingScheduler;
  executions: Array<[string, string]>;
  errors: string[];
  runCalls: () => number;
  timers: NodeJS.Timeout[];
} {
  const executions: Array<[string, string]> = [];
  const errors: string[] = [];
  let runCalls = 0;
  const timers: NodeJS.Timeout[] = [];

  const job = {
    schedule: (_intervalMs: number, run: () => Promise<unknown>) => {
      // Record that the interval was armed; do not actually fire it in tests.
      const timer = setInterval(() => void run(), 60_000);
      timer.unref?.();
      timers.push(timer);
      return timer;
    },
    run: async () => {
      runCalls += 1;
      if (options.fail) throw new Error("mongo down");
      return {
        considered: 0,
        stationsUpdated: 0,
        secretKeyMismatches: 0,
        skipped: false,
      };
    },
  } as unknown as DeyePollingJob;

  const metrics = {
    jobExecution: (name: string, result: string) => {
      executions.push([name, result]);
    },
    deyePollingError: (type: string) => errors.push(type),
  } as unknown as MetricsService;

  const instance = new DeyePollingScheduler(
    {
      capabilities: {
        deyePolling:
          options.capability === undefined ? true : options.capability,
      },
      deyeFetchIntervalMs: 120_000,
    } as never,
    job,
    metrics,
  );
  return { instance, executions, errors, runCalls: () => runCalls, timers };
}

test("the scheduler runs an immediate tick on bootstrap", async () => {
  const { instance, runCalls, timers } = scheduler({});

  await instance.onApplicationBootstrap();

  // Matches the legacy Python job's `next_run_time = datetime.now()` behavior:
  // a tick runs immediately on start, not after one full interval.
  assert.equal(runCalls(), 1);
  assert.equal(timers.length, 1);
  timers.forEach((timer) => clearInterval(timer));
});

test("the scheduler stays idle while the flag is off", async () => {
  const { instance, runCalls, timers } = scheduler({ capability: false });

  await instance.onApplicationBootstrap();

  // No tick runs on a back-end-owned capability.
  assert.equal(runCalls(), 0);
  assert.equal(timers.length, 0);
});

test("a failed bootstrap tick records an error and still arms the timer", async () => {
  const { instance, executions, errors, runCalls, timers } = scheduler({
    fail: true,
  });

  await instance.onApplicationBootstrap();

  assert.equal(runCalls(), 1);
  assert.deepEqual(executions, [["deye-polling", "error"]]);
  assert.deepEqual(errors, ["exception"]);
  assert.equal(timers.length, 1);
  timers.forEach((timer) => clearInterval(timer));
});
