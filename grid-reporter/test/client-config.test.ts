import assert from "node:assert/strict";
import { test } from "node:test";
import { parseClientConfig } from "../src/clients/client-config.js";

test("parseClientConfig reads nested deye credentials", () => {
  const client = parseClientConfig(
    {
      client_id: "alpha",
      station_id: 42,
      poll_interval: "120",
      ext_data_url: "http://ext/data",
      ext_data_token: "Bearer tok",
      deye: {
        base_url: "https://deye",
        app_id: "app",
        app_secret: "secret",
        email: "e@mail",
        password: "pw",
      },
    },
    { deyeBaseUrl: null },
  );
  assert.equal(client.clientId, "alpha");
  assert.equal(client.stationId, 42);
  assert.equal(client.pollInterval, 120);
  assert.equal(client.extDataUrl, "http://ext/data");
  assert.equal(client.extDataToken, "Bearer tok");
  assert.deepEqual(client.deye, {
    baseUrl: "https://deye",
    appId: "app",
    appSecret: "secret",
    email: "e@mail",
    password: "pw",
  });
});

test("parseClientConfig accepts flat credentials and the global base url", () => {
  const client = parseClientConfig(
    {
      client_id: "beta",
      station_id: "7",
      app_id: "app",
      app_secret: "secret",
      email: "e@mail",
      password: "pw",
    },
    { deyeBaseUrl: "https://global-deye" },
  );
  assert.equal(client.clientId, "beta");
  assert.equal(client.stationId, 7);
  assert.equal(client.deye.baseUrl, "https://global-deye");
  assert.equal(client.pollInterval, null);
  assert.equal(client.extDataUrl, null);
  assert.equal(client.extDataToken, null);
});

test("parseClientConfig rejects entries missing credentials or ids", () => {
  assert.throws(
    () =>
      parseClientConfig(
        { client_id: "x", station_id: 1, deye: { app_id: "app" } },
        { deyeBaseUrl: "https://deye" },
      ),
    /Missing DEYE credentials/,
  );
  assert.throws(
    () =>
      parseClientConfig(
        {
          station_id: 1,
          deye: {
            base_url: "https://deye",
            app_id: "a",
            app_secret: "s",
            email: "e",
            password: "p",
          },
        },
        { deyeBaseUrl: null },
      ),
    /Missing client_id/,
  );
  assert.throws(
    () =>
      parseClientConfig(
        {
          client_id: "x",
          deye: {
            base_url: "https://deye",
            app_id: "a",
            app_secret: "s",
            email: "e",
            password: "p",
          },
        },
        { deyeBaseUrl: null },
      ),
    /Missing station_id/,
  );
  assert.throws(
    () => parseClientConfig(null, { deyeBaseUrl: null }),
    /must be an object/,
  );
  assert.throws(
    () =>
      parseClientConfig(
        {
          client_id: "x",
          station_id: "not-numeric",
          deye: {
            base_url: "https://deye",
            app_id: "a",
            app_secret: "s",
            email: "e",
            password: "p",
          },
        },
        { deyeBaseUrl: null },
      ),
    /Invalid station_id/,
  );
});
