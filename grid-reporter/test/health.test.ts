import assert from "node:assert/strict";
import { test } from "node:test";
import { HealthController } from "../src/health/health.controller.js";
import { HealthService } from "../src/health/health.service.js";

function healthyClients(count = 0) {
  return {
    health: () => ({
      status: "healthy" as const,
      component: "deye_clients",
      details: { clients_loaded: count },
    }),
  };
}

function healthyState() {
  return {
    health: () => ({
      status: "healthy" as const,
      component: "state_store",
      details: { path: "/app/state.json" },
    }),
  };
}

function unhealthyState() {
  return {
    health: () => ({
      status: "unhealthy" as const,
      component: "state_store",
      message: "disk full",
    }),
  };
}

test("health reports both checks and is healthy with zero clients", () => {
  const service = new HealthService(
    healthyClients(0) as any,
    healthyState() as any,
  );
  const report = service.health();
  assert.equal(report.status, "healthy");
  assert.equal(report.checks.deye_clients.status, "healthy");
  assert.equal(report.checks.state_store.status, "healthy");
  assert.equal(
    (report.checks.deye_clients.details as Record<string, unknown>)
      .clients_loaded,
    0,
  );
});

test("health is unhealthy when a check fails", () => {
  const service = new HealthService(
    healthyClients(1) as any,
    unhealthyState() as any,
  );
  assert.equal(service.health().status, "unhealthy");
  assert.equal(service.readiness().status, "not_ready");
});

test("readiness is ready when both critical checks pass", () => {
  const service = new HealthService(
    healthyClients(2) as any,
    healthyState() as any,
  );
  const result = service.readiness();
  assert.equal(result.status, "ready");
  assert.deepEqual(Object.keys(result.checks).sort(), [
    "deye_clients",
    "state_store",
  ]);
});

test("liveness returns the exact alive body", () => {
  const controller = new HealthController({} as any);
  assert.deepEqual(controller.liveness(), { status: "alive" });
});

test("readiness endpoint returns 503 when not ready and 200 when ready", () => {
  const readyController = new HealthController(
    new HealthService(healthyClients(1) as any, healthyState() as any),
  );
  const notReadyController = new HealthController(
    new HealthService(healthyClients(1) as any, unhealthyState() as any),
  );

  const makeResponse = () => {
    const state = { code: 200 };
    return {
      state,
      response: {
        status: (code: number) => {
          state.code = code;
          return undefined;
        },
      } as any,
    };
  };

  const readyResponse = makeResponse();
  const ready = readyController.readiness(readyResponse.response);
  assert.equal(ready.status, "ready");
  assert.equal(readyResponse.state.code, 200);

  const notReadyResponse = makeResponse();
  const notReady = notReadyController.readiness(notReadyResponse.response);
  assert.equal(notReady.status, "not_ready");
  assert.equal(notReadyResponse.state.code, 503);
});
