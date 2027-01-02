import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  DeyeClient,
  DeyeStationData,
} from "@svitlo-power/shared-typescript";
import type { ClientConfig } from "../src/clients/client-config.js";
import { ClientPollingService } from "../src/polling/client-polling.service.js";
import type { StoredState } from "../src/state/state-store.service.js";

const client: ClientConfig = {
  clientId: "c1",
  stationId: 42,
  deye: {
    baseUrl: "http://deye",
    appId: "a",
    appSecret: "s",
    email: "e",
    password: "p",
  },
  pollInterval: null,
  extDataUrl: "http://ext",
  extDataToken: "tok",
};

function fakeDeye(result: DeyeStationData | null): DeyeClient {
  return {
    init: async () => {},
    shutdown: async () => {},
    refreshToken: async () => {},
    request: async () => null,
    getStationList: async () => null,
    getStationData: async () => result,
  };
}

function harness(options: {
  previous: Partial<StoredState> | null;
  raw: DeyeStationData | null;
  sendResult?: boolean;
}) {
  const calls = {
    sends: [] as unknown[],
    saves: [] as StoredState[],
  };
  const stateStore = {
    load: () => options.previous,
    save: (_id: string, state: StoredState) => {
      calls.saves.push(state);
    },
  };
  const extData = {
    send: async (_client: ClientConfig, payload: unknown) => {
      calls.sends.push(payload);
      return options.sendResult ?? true;
    },
  };
  const service = new ClientPollingService(stateStore as any, extData as any);
  return { service, calls };
}

test("unchanged grid state posts nothing and does not save", async () => {
  const { service, calls } = harness({
    previous: { grid_state: true },
    raw: { success: true, gridPower: 5 } as DeyeStationData,
  });
  await service.pollAndSync(
    client,
    fakeDeye({ success: true, gridPower: 5 } as DeyeStationData),
  );
  assert.equal(calls.sends.length, 0);
  assert.equal(calls.saves.length, 0);
});

test("changed grid state posts and saves after a successful POST", async () => {
  const { service, calls } = harness({
    previous: { grid_state: true },
    raw: null,
    sendResult: true,
  });
  const raw = {
    success: true,
    data: { gridPower: 0 },
  } as unknown as DeyeStationData;
  await service.pollAndSync(client, fakeDeye(raw));
  assert.deepEqual(calls.sends, [{ grid_power: { state: false } }]);
  assert.equal(calls.saves.length, 1);
  assert.equal(calls.saves[0].grid_state, false);
});

test("first observation always posts", async () => {
  const { service, calls } = harness({
    previous: null,
    raw: null,
    sendResult: true,
  });
  const raw = {
    success: true,
    data: { gridPower: 2 },
  } as unknown as DeyeStationData;
  await service.pollAndSync(client, fakeDeye(raw));
  assert.deepEqual(calls.sends, [{ grid_power: { state: true } }]);
  assert.equal(calls.saves.length, 1);
});

test("a failed POST does not advance the saved state", async () => {
  const { service, calls } = harness({
    previous: { grid_state: true },
    raw: null,
    sendResult: false,
  });
  const raw = {
    success: true,
    data: { gridPower: 0 },
  } as unknown as DeyeStationData;
  await service.pollAndSync(client, fakeDeye(raw));
  assert.equal(calls.sends.length, 1);
  assert.equal(calls.saves.length, 0);
});

test("Deye unavailable is skipped without posting or saving", async () => {
  const { service, calls } = harness({
    previous: { grid_state: true },
    raw: null,
  });
  await service.pollAndSync(
    client,
    fakeDeye({ success: false } as unknown as DeyeStationData),
  );
  assert.equal(calls.sends.length, 0);
  assert.equal(calls.saves.length, 0);
});

test("missing grid_state is skipped without posting or saving", async () => {
  const { service, calls } = harness({
    previous: { grid_state: true },
    raw: null,
  });
  await service.pollAndSync(
    client,
    fakeDeye({ success: true, data: {} } as unknown as DeyeStationData),
  );
  assert.equal(calls.sends.length, 0);
  assert.equal(calls.saves.length, 0);
});
