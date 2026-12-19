import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { getConnectionToken } from "@nestjs/mongoose";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { identityConfig } from "../src/config/identity.config.js";
import { HealthModule } from "../src/health/health.module.js";
import { createMetricsServer } from "../src/metrics/metrics.server.js";
import { MetricsService } from "../src/metrics/metrics.service.js";

describe("health and metrics endpoints", () => {
  let app: INestApplication;
  const fakeConnection = { readyState: 1 };

  before(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [HealthModule],
    })
      .overrideProvider(getConnectionToken())
      .useValue(fakeConnection)
      .useMocker((token) => {
        if (token === getConnectionToken()) return fakeConnection;
        return undefined;
      })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  after(async () => {
    await app.close();
  });

  it("GET /health/live returns 200 alive", async () => {
    const res = await request(app.getHttpServer()).get("/health/live");
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "alive");
  });

  it("GET /health/ready returns 200 when identity DB is connected", async () => {
    fakeConnection.readyState = 1;
    const res = await request(app.getHttpServer()).get("/health/ready");
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "ready");
    assert.equal(res.body.checks.mongo, "healthy");
  });

  it("GET /health/ready returns 503 when identity DB is unreachable", async () => {
    fakeConnection.readyState = 0;
    const res = await request(app.getHttpServer()).get("/health/ready");
    assert.equal(res.status, 503);
    assert.notEqual(res.body.status, "ready");
    assert.equal(res.body.checks.mongo, "unhealthy");
  });

  it("metrics server serves Prometheus metrics on GET /metrics only", async () => {
    const metrics = new MetricsService({
      ...identityConfig(),
      version: "1.2.3-test",
    });
    metrics.recordTokenIssued("client_credentials", "success");
    metrics.recordTokenExchange("success");

    const server = createMetricsServer(metrics);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    const { port } = server.address() as AddressInfo;
    try {
      const ok = await fetch(`http://127.0.0.1:${port}/metrics`);
      assert.equal(ok.status, 200);
      const body = await ok.text();
      assert.match(
        body,
        /service_version_info\{service="identity",version="1\.2\.3-test"\} 1/,
      );
      assert.match(
        body,
        /identity_tokens_issued_total\{grant_type="client_credentials",result="success"\} 1/,
      );
      assert.match(body, /identity_token_exchange_total\{result="success"\} 1/);

      const notFound = await fetch(`http://127.0.0.1:${port}/health/live`);
      assert.equal(notFound.status, 404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
