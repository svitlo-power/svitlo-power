import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { ValidationPipe } from "@nestjs/common";
import { Types } from "mongoose";
import { AdminReadService } from "../src/http/admin-read.service.js";
import { AdminReadController } from "../src/http/admin-read.controller.js";
import {
  BuildingsSummaryRequestDto,
  ExtDataQueryDto,
  PushDeviceSubscriptionsRequestDto,
  StationsDataQueryDto,
} from "../src/http/admin-read.dto.js";
import { toDataQuery } from "../src/http/ext-data-query.js";
import { TelegramInfoService } from "../src/messages/delivery/telegram-info.service.js";
import { COLUMN_DATA_TYPE } from "@svitlo-power/shared-typescript";

/**
 * Phase 6.2a admin read tests (#217).
 *
 * The service is constructed with hand-written repository fakes, so these run
 * without MongoDB, Redis or Telegram. They pin the enriched shapes the legacy
 * admin services build (Telegram names with the `"Invalid … identifier"`
 * fallbacks, station `connectionName`, ext-device `gridState`, push-topic
 * `subscribers`) and the power-logs period computation ported from
 * `ReadOnlyDashboardService.get_power_logs`.
 */

const CONTRACT_PATH = process.env.PROCESSING_CONTRACT_PATH
  ? resolve(process.env.PROCESSING_CONTRACT_PATH)
  : resolve(process.cwd(), "contracts/processing-api.v1.openapi.json");

function id(): string {
  return new Types.ObjectId().toHexString();
}

function fakeTelegram(
  overrides: {
    botUsername?: string | null;
    chatTitle?: string | null;
    chatUsername?: string | null;
  } = {},
) {
  return {
    getBotInfo: async () =>
      overrides.botUsername === undefined
        ? { username: "mybot" }
        : overrides.botUsername === null
          ? null
          : { username: overrides.botUsername },
    getChatInfo: async () => {
      if (overrides.chatTitle === null && overrides.chatUsername === null) {
        return null;
      }
      return {
        title: overrides.chatTitle ?? "My Channel",
        username: overrides.chatUsername ?? "mychannel",
      };
    },
  } as unknown as TelegramInfoService;
}

function makeService(overrides: Record<string, unknown> = {}) {
  const depOverrides = { ...overrides };
  const configOverrides = (depOverrides.config ?? {}) as Record<
    string,
    unknown
  >;
  const identity = depOverrides.identity;
  delete depOverrides.config;
  delete depOverrides.identity;
  const deps: Record<string, unknown> = {
    dashboard: {
      getBuildings: async () => [
        {
          id: id(),
          name: { en: "Home" },
          color: "#fff",
          enabled: true,
          order: 1,
          stationId: id(),
          reportUserIds: [id()],
        },
      ],
      getBuildingById: async () => ({
        id: id(),
        name: { en: "Home" },
        color: "#fff",
        enabled: true,
        order: 1,
        stationId: id(),
        reportUserIds: [id()],
      }),
      getStationsByIds: async () => new Map(),
    },
    stations: {
      getAdminStations: async () => [],
      getAdminStation: async () => null,
    },
    stationConnections: {
      getConnectionNames: async () => new Map(),
    },
    bots: {
      getBots: async () => [
        { id: id(), token: "tok", enabled: true, hookEnabled: false },
      ],
      getBot: async () => ({
        id: id(),
        token: "tok",
        enabled: true,
        hookEnabled: false,
      }),
    },
    chats: {
      getAllowedChats: async () => [
        {
          id: id(),
          chatId: "123",
          botId: id(),
          approveDate: new Date("2026-01-01T00:00:00.000Z"),
        },
      ],
      getChatRequests: async () => [],
      getAllowedChat: async () => null,
      getChatRequest: async () => null,
    },
    messages: {
      getMessages: async () => [
        {
          id: id(),
          channelId: "-100",
          name: "Morning",
          messageTemplate: "hi",
          shouldSendTemplate: null,
          timeoutTemplate: null,
          templateMacros: null,
          botId: id(),
          lastSentTime: null,
          enabled: true,
          language: "uk",
          stationIds: [],
          migrated: false,
        },
      ],
      getMessage: async () => null,
    },
    extData: {
      getExtData: async () => ({
        data: [],
        paging: { page: 0, pageSize: 10, total: 0 },
      }),
      getExtDataById: async () => null,
      getLastExtDataByUserId: async () => ({
        gridState: true,
        receivedAt: new Date(),
      }),
      getExtDataStatistics: async () => [],
      getLastExtDataBeforeDate: async () => null,
    },
    extDevices: {
      getAllDevices: async () => [
        {
          id: id(),
          macAddress: "AA:BB",
          fwVersion: "1",
          fsVersion: "1",
          uptime: 5,
          updatedAt: new Date(),
          userId: id(),
        },
      ],
      getDeviceById: async () => null,
    },
    pushTopics: {
      getAllTopics: async () => [
        {
          id: id(),
          key: "outages",
          name: { en: "Outages" },
          description: { en: "Outage alerts" },
          enabled: true,
          order: 0,
        },
      ],
      getEnabledTopics: async () => [
        {
          id: id(),
          key: "outages",
          name: { en: "Outages" },
          description: { en: "Outage alerts" },
          enabled: true,
          order: 0,
        },
      ],
      getTopic: async () => null,
    },
    pushDevices: {
      countTopicDevices: async () => 7,
      getDevice: async () => null,
      // Stores verbatim: the schema has no Mongoose defaults, so the fake
      // must not invent them — the service is responsible for passing them.
      saveDevice: async (device: Record<string, unknown>) => ({
        id: (device._id as string) ?? id(),
        token: device.token ?? "tok",
        platform: device.platform ?? "android",
        language: device.language ?? "uk",
        enabled: device.enabled as boolean,
        disabledTopics: device.disabled_topics ?? [],
        buildingIds: device.buildings ?? [],
        appVersion: device.app_version ?? null,
        createdAt: device.created_at ?? new Date("2026-01-01T00:00:00.000Z"),
        lastSeen: device.last_seen ?? new Date("2026-01-02T00:00:00.000Z"),
      }),
      deleteDevice: async () => true,
      getAllDevices: async () => [
        {
          id: id(),
          token: "tok",
          platform: "android" as const,
          language: "uk",
          enabled: true,
          disabledTopics: [],
          buildingIds: [],
          appVersion: "1.0",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          lastSeen: new Date("2026-01-02T00:00:00.000Z"),
        },
      ],
    },
    stationsData: {
      getStationDataRange: async () => [],
      getFullStationData: async () => [],
      getFullStationDataRange: async () => [],
      getFullStationDataRecords: async () => [],
      getLastStationData: async () => null,
      getLastExtDataByUserIds: async () => new Map(),
      getAverageColumn: async () => 0,
      getAssumedConnectionStatus: async () => "NORMAL" as const,
    },
    visits: {
      getTodayStats: async () => ({ total: 42, today: 3 }),
    },
    users: {
      getUsers: async () => [
        {
          id: id(),
          name: "reporter1",
          isActive: true,
          isReporter: true,
          isAdmin: false,
          reportMode: "event" as const,
          hasApiKey: true,
          apiKey: "key-123",
        },
      ],
      getUserById: async () => null,
      getUser: async () => null,
    },
    schedules: {
      getSchedule: async () => ({}),
    },
    settings: {
      getAllSettings: async () => [
        {
          key: "dashboard_title",
          label: { en: "Title" },
          description: { en: "Dashboard title" },
          setting_type: "localizable_text",
          default_value: { en: "Dashboard" },
          value: { en: "Home" },
          validation: null,
          editable: true,
          category_id: "cat-1",
          created_at: new Date("2026-01-01T00:00:00.000Z"),
          updated_at: new Date("2026-01-02T00:00:00.000Z"),
        },
      ],
      getSettingsByKeys: async () => new Map(),
      getSetting: async () => null,
      getCategories: async () => [
        { id: "cat-1", key: "dashboard", label: { en: "Dashboard" } },
      ],
      getLocalizableText: async () => ({ en: "Home" }),
      getBoolean: async () => false,
      getValue: async () => null,
      getText: async () => "",
      getInt: async (_key: string, fallback: number) => fallback,
    },
    telegram: fakeTelegram(),
    ...depOverrides,
  };

  return new AdminReadService(
    {
      deyeReportIntervalSeconds: 300,
      deyeAssumedOfflineReports: 3,
      ...configOverrides,
    } as never,
    deps.dashboard as never,
    deps.stations as never,
    deps.stationConnections as never,
    deps.bots as never,
    deps.chats as never,
    deps.messages as never,
    deps.extData as never,
    deps.extDevices as never,
    deps.pushTopics as never,
    deps.pushDevices as never,
    deps.stationsData as never,
    deps.users as never,
    deps.schedules as never,
    deps.telegram as never,
    deps.settings as never,
    deps.visits as never,
    undefined,
    undefined,
    undefined,
    identity as never,
  );
}

test("buildings list mirrors the legacy BuildingResponse shape", async () => {
  const service = makeService();
  const buildings = await service.listBuildings(true);
  assert.equal(buildings.length, 1);
  assert.equal(buildings[0].hasBoundStation, true);
  assert.equal(buildings[0].enabled, true);
  assert.ok(buildings[0].stationId);
});

test("user reads and dropdowns use Identity without returning stored tokens", async () => {
  const calls: string[] = [];
  const service = makeService({
    config: { usersViaIdentity: true },
    identity: {
      get: async (path: string) => {
        calls.push(path);
        if (path === "/internal/v1/users") {
          return [
            {
              id: "user-1",
              name: "reporter",
              isActive: true,
              roles: ["reporter"],
              hasApiKey: true,
              reportMode: "event",
            },
            {
              id: "user-2",
              name: "admin",
              isActive: true,
              roles: ["admin"],
              hasApiKey: false,
              reportMode: null,
            },
          ];
        }
        if (path === "/internal/v1/users/user-1") {
          return {
            id: "user-1",
            name: "reporter",
            isActive: true,
            roles: ["reporter"],
            hasApiKey: true,
            reportMode: "event",
          };
        }
        return [{ value: "user-1", text: "reporter" }];
      },
    },
    users: {
      getUsers: async () => {
        assert.fail(
          "users must be read from Identity while the flag is enabled",
        );
      },
      getUserById: async () => {
        assert.fail(
          "users must be read from Identity while the flag is enabled",
        );
      },
      getUser: async () => {
        assert.fail(
          "users must be read from Identity while the flag is enabled",
        );
      },
    },
  });

  const users = await service.listUsers();
  const user = await service.getUser("user-1");
  const lookup = await service.getLookupValues("reporter_user");

  assert.equal(users[0].isAdmin, false);
  assert.equal(users[1].isAdmin, true);
  assert.equal(user?.isAdmin, false);
  assert.equal(users[0].hasApiKey, true);
  assert.equal(users[0].apiKey, null);
  assert.deepEqual(lookup, [{ value: "user-1", text: "reporter" }]);
  assert.deepEqual(calls, [
    "/internal/v1/users",
    "/internal/v1/users/user-1",
    "/internal/v1/lookups/reporter_user",
  ]);
});

test("bots resolve the Telegram username and fall back to the placeholder", async () => {
  const ok = makeService();
  const [bot] = await ok.listBots();
  assert.equal(bot.name, "mybot");

  // The legacy bots surface initializes "Invalid bot token" (unlike
  // chats/messages, which use "Invalid bot identifier").
  const failing = makeService({
    telegram: fakeTelegram({ botUsername: null }),
  });
  const [failed] = await failing.listBots();
  assert.equal(failed.name, "Invalid bot token");
});

test("chats keep the Invalid bot identifier placeholder", async () => {
  const failing = makeService({
    telegram: fakeTelegram({
      botUsername: null,
      chatTitle: null,
      chatUsername: null,
    }),
  });
  const [chat] = await failing.listAllowedChats();
  assert.equal(chat.botName, "Invalid bot identifier");
  assert.equal(chat.chatName, "Invalid chat identifier");
});

test("telegram lookups are memoized per request", async () => {
  let botInfoCalls = 0;
  const sharedBotId = id();
  const service = makeService({
    telegram: {
      getBotInfo: async () => {
        botInfoCalls += 1;
        return { username: "sharedbot" };
      },
      getChatInfo: async () => ({ title: "Chan", username: "chan" }),
    },
    chats: {
      getAllowedChats: async () => [
        {
          id: id(),
          chatId: "1",
          botId: sharedBotId,
          approveDate: new Date("2026-01-01T00:00:00.000Z"),
        },
        {
          id: id(),
          chatId: "2",
          botId: sharedBotId,
          approveDate: new Date("2026-01-01T00:00:00.000Z"),
        },
        {
          id: id(),
          chatId: "3",
          botId: sharedBotId,
          approveDate: new Date("2026-01-01T00:00:00.000Z"),
        },
      ],
    },
  });
  const chats = await service.listAllowedChats();
  assert.equal(chats.length, 3);
  assert.equal(botInfoCalls, 1);
  // Aware-datetime isoformat shape: +00:00, no fractional part when zero.
  assert.equal(chats[0].approveDate, "2026-01-01T00:00:00+00:00");
});

test("allowed chats resolve chat and bot names", async () => {
  const service = makeService();
  const [chat] = await service.listAllowedChats();
  assert.equal(chat.chatName, "mychannel");
  assert.equal(chat.botName, "mybot");
});

test("messages resolve channel title and bot name", async () => {
  const service = makeService();
  const [message] = await service.listMessages();
  assert.equal(message.channelName, "My Channel");
  assert.equal(message.botName, "mybot");
  assert.equal(message.migrated, false);
});

test("ext devices carry the owner's latest grid state", async () => {
  const service = makeService();
  const [device] = await service.listExtDevices();
  assert.equal(device.gridState, true);
  assert.equal(device.macAddress, "AA:BB");
});

test("push topics carry the subscriber count", async () => {
  const service = makeService();
  const [topic] = await service.listPushTopics();
  assert.equal(topic.subscribers, 7);
  assert.equal(topic.key, "outages");
});

test("users mirror the legacy apiKey field", async () => {
  const service = makeService();
  const [user] = await service.listUsers();
  assert.equal(user.apiKey, "key-123");
  assert.equal(user.isReporter, true);
});

test("power logs with no events span the whole range in the initial state", async () => {
  const service = makeService();
  const start = new Date("2026-03-10T00:00:00.000Z");
  const end = new Date("2026-03-10T02:00:00.000Z");
  const result = await service.getPowerLogs(id(), start, end);
  assert.ok(result);
  assert.equal(result.totalSeconds, 7200);
  assert.equal(result.totalUnavailableSeconds, 7200);
  assert.equal(result.periods.length, 1);
  assert.equal(result.periods[0].isAvailable, false);
});

test("power logs return null for an unknown building", async () => {
  const service = makeService({
    dashboard: { getBuildingById: async () => null },
  });
  const result = await service.getPowerLogs(
    id(),
    new Date("2026-03-10T00:00:00.000Z"),
    new Date("2026-03-10T02:00:00.000Z"),
  );
  assert.equal(result, null);
});

test("ext-data query conversion preserves paging, sorting and date offsets", () => {
  const query = toDataQuery({
    paging: { page: 1, pageSize: 25 },
    sorting: { column: "received_at", order: "desc" },
    filters: [
      {
        column: "received_at",
        dataType: COLUMN_DATA_TYPE.DateTime,
        value: { value: "2026-03-10T00:00:00+02:00" },
      },
      {
        column: "grid_state",
        dataType: COLUMN_DATA_TYPE.Boolean,
        value: true,
      },
    ],
  } as never);

  assert.deepEqual(query.paging, { page: 1, pageSize: 25 });
  assert.deepEqual(query.sorting, { column: "received_at", order: "desc" });
  const dateFilter = query.filters?.[0];
  assert.ok(dateFilter && dateFilter.dataType === COLUMN_DATA_TYPE.DateTime);
  if (dateFilter && dateFilter.dataType === COLUMN_DATA_TYPE.DateTime) {
    const value = dateFilter.value as { value: Date; offset?: string };
    assert.equal(value.value.toISOString(), "2026-03-09T22:00:00.000Z");
    assert.equal(value.offset, "+02:00");
  }
});

test("settings are grouped by category with the legacy snake_case shape", async () => {
  const service = makeService();
  const result = await service.listSettings();
  const category = result.categories["cat-1"];
  assert.ok(category);
  assert.equal(category.label.en, "Dashboard");
  assert.equal(category.settings.length, 1);
  const setting = category.settings[0];
  assert.equal(setting.key, "dashboard_title");
  assert.equal(setting.setting_type, "localizable_text");
  assert.equal(setting.category_id, "cat-1");
  // Legacy naive-UTC isoformat: no zone suffix, six fractional digits.
  assert.equal(setting.created_at, "2026-01-01T00:00:00");
});

test("dashboard config mirrors the legacy get_config shape", async () => {
  const service = makeService();
  const config = await service.getDashboardConfig();
  assert.deepEqual(config.title, { en: "Home" });
  assert.equal(config.outagesSchedule.enable, false);
  assert.equal(config.enableOutagesSchedule, false);
});

test("ext-data query DTO passes the global ValidationPipe with filters", async () => {
  // Regression: `FilterConfigDto.value` had no validator decorator, so the
  // pipe (`forbidNonWhitelisted`) rejected every filter as an unknown
  // property. The direct `toDataQuery` test above cannot see that; this one
  // runs the same pipe configuration as `main.ts`.
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const body = {
    paging: { page: 0, pageSize: 10 },
    sorting: { column: "received_at", order: "desc" },
    filters: [{ column: "grid_state", value: "true", dataType: 8 }],
  };
  const dto = await pipe.transform(body, {
    type: "body",
    metatype: ExtDataQueryDto,
    data: "",
  });
  assert.equal(dto.filters?.[0].value, "true");
  assert.equal(dto.filters?.[0].dataType, COLUMN_DATA_TYPE.Boolean);
});

test("buildings summary DTO passes the global ValidationPipe", async () => {
  // Same regression class as the ext-data filter: a DTO field with only
  // `@ApiProperty` is rejected by `forbidNonWhitelisted`.
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const dto = await pipe.transform(
    { buildingIds: ["507f1f77bcf86cd799439011"] },
    { type: "body", metatype: BuildingsSummaryRequestDto, data: "" },
  );
  assert.deepEqual(dto.buildingIds, ["507f1f77bcf86cd799439011"]);
});

test("push subscriptions DTO rejects non-ObjectId building ids", async () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  await assert.rejects(
    pipe.transform(
      { token: "tok", buildings: ["not-an-object-id"] },
      { type: "body", metatype: PushDeviceSubscriptionsRequestDto, data: "" },
    ),
  );
  const dto = await pipe.transform(
    { token: "tok", buildings: ["507f1f77bcf86cd799439011"] },
    { type: "body", metatype: PushDeviceSubscriptionsRequestDto, data: "" },
  );
  assert.deepEqual(dto.buildings, ["507f1f77bcf86cd799439011"]);
});

test("the contract publishes every Phase 6.2a read endpoint", () => {
  const document = JSON.parse(readFileSync(CONTRACT_PATH, "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const expected = [
    "/internal/v1/buildings",
    "/internal/v1/buildings/{id}",
    "/internal/v1/buildings/{id}/power-logs",
    "/internal/v1/stations",
    "/internal/v1/stations/{id}",
    "/internal/v1/outage-schedules/regions",
    "/internal/v1/outage-schedules/providers/{region}",
    "/internal/v1/outage-schedules/queues/{regionId}/{dsoId}",
    "/internal/v1/outage-schedules/schedule/{queue}",
    "/internal/v1/users",
    "/internal/v1/users/{id}",
    "/internal/v1/bots",
    "/internal/v1/bots/{id}",
    "/internal/v1/chats/{id}",
    "/internal/v1/allowed-chats",
    "/internal/v1/allowed-chats/{id}",
    "/internal/v1/chat-requests",
    "/internal/v1/chat-requests/{id}",
    "/internal/v1/messages",
    "/internal/v1/messages/{id}",
    "/internal/v1/messages/get-channel",
    "/internal/v1/ext-data/query",
    "/internal/v1/ext-data/{id}",
    "/internal/v1/ext-devices",
    "/internal/v1/ext-devices/{id}",
    "/internal/v1/push-topics",
    "/internal/v1/push-topics/enabled",
    "/internal/v1/push-topics/{key}",
    "/internal/v1/push-devices/register",
    "/internal/v1/push-devices/current",
    "/internal/v1/push-devices/subscriptions",
    "/internal/v1/push-devices/unregister",
    "/internal/v1/settings",
    "/internal/v1/settings/{key}",
    "/internal/v1/dashboard-config",
    "/internal/v1/buildings/summary",
    "/internal/v1/buildings/with-summary",
    "/internal/v1/stations-data/query",
    "/internal/v1/stations-data/{id}",
    "/internal/v1/lookups/{name}",
    "/internal/v1/push-devices",
    "/internal/v1/visits/stats",
    "/internal/v1/users/by-name/{name}",
  ];
  for (const path of expected) {
    assert.ok(document.paths[path], `missing contract path ${path}`);
  }
  // Power logs is a POST query, not a GET.
  assert.ok(document.paths["/internal/v1/buildings/{id}/power-logs"].post);
  assert.ok(document.paths["/internal/v1/ext-data/query"].post);
  assert.ok(document.paths["/internal/v1/buildings/summary"].post);
  assert.ok(document.paths["/internal/v1/stations-data/query"].post);
});

test("building summary mirrors the legacy reporter-state computation", async () => {
  const userA = id();
  const userB = id();
  const stationId = id();
  const service = makeService({
    dashboard: {
      getBuildings: async () => [
        {
          id: id(),
          name: { en: "Home" },
          color: "#fff",
          enabled: true,
          order: 1,
          stationId,
          reportUserIds: [userA, userB],
        },
      ],
      getStationsByIds: async () =>
        new Map([
          [
            stationId,
            {
              id: stationId,
              stationId: 1,
              stationName: "S1",
              stationAlias: null,
              gridInterconnectionType: null,
              connectionStatus: "NORMAL",
              batteryCapacity: 10,
              dischargeTargetSoc: null,
              chargeTargetSoc: null,
              enabled: true,
              order: 1,
            },
          ],
        ]),
    },
    stationsData: {
      getLastExtDataByUserIds: async () =>
        new Map([[userA, { gridState: true, receivedAt: new Date() }]]),
      getLastStationData: async () => ({
        batterySoc: 55,
        chargePower: -1500,
        dischargePower: 0,
        generationPower: 0,
        wirePower: 0,
        consumptionPower: 1200,
        lastUpdateTime: new Date(),
      }),
      getAverageColumn: async () => 0,
      getAssumedConnectionStatus: async () => "NORMAL" as const,
    },
    settings: {
      getInt: async (_key: string, fallback: number) => fallback,
    },
  });
  const [summary] = await service.getBuildingsSummary(["x"]);
  // One of two reporters has no observation: the legacy percentage divides
  // by the full report-user count, so 1/2 -> 50.
  assert.equal(summary.isGridAvailable, true);
  assert.equal(summary.gridAvailabilityPct, 50);
  assert.equal(summary.hasMixedReporterStates, true);
  assert.equal(summary.isCharging, true);
  assert.equal(summary.isDischarging, false);
  assert.equal(summary.isOffline, false);
  assert.equal(summary.batteryPercent, 55);
  assert.equal(summary.consumptionPower, "1.20");
  assert.equal(summary.consumptionPowerWatts, 1200);
  // generation and wire both zero while charging -> recuperation.
  assert.equal(summary.chargeSource, "Recuperation");
  assert.equal(summary.chargePower, 1.5);
  assert.equal(summary.chargePowerWatts, 1500);
});

test("building summary without reporters leaves grid fields null", async () => {
  const service = makeService({
    dashboard: {
      getBuildings: async () => [
        {
          id: id(),
          name: { en: "Home" },
          color: "#fff",
          enabled: true,
          order: 1,
          stationId: null,
          reportUserIds: [],
        },
      ],
      getStationsByIds: async () => new Map(),
    },
  });
  const [summary] = await service.getBuildingsSummary(["x"]);
  assert.equal(summary.isGridAvailable, null);
  assert.equal(summary.gridAvailabilityPct, null);
  assert.equal(summary.hasMixedReporterStates, null);
  assert.equal(summary.chargeSource, "None");
});

test("stations-data query downsamples and resolves the alias name", async () => {
  const stationId = id();
  const base = new Date("2026-01-01T00:00:00.000Z").getTime();
  const records = Array.from({ length: 10 }, (_, i) => ({
    batterySoc: 50 + i,
    chargePower: -100 * (i + 1),
    dischargePower: 10 * i,
    generationPower: 0,
    wirePower: 0,
    consumptionPower: 100 * i,
    lastUpdateTime: new Date(base + i * 60_000),
  }));
  const service = makeService({
    stations: {
      getAdminStations: async () => [
        {
          id: stationId,
          stationId: 1,
          stationName: "Fallback",
          stationAlias: { en: "Alias EN", uk: "Alias UK" },
          connectionStatus: null,
          gridInterconnectionType: null,
          lastUpdateTime: null,
          installedCapacity: null,
          batteryCapacity: 10,
          dischargeTargetSoc: null,
          chargeTargetSoc: null,
          enabled: true,
          order: 1,
          connectionId: null,
          connectionName: null,
        },
      ],
    },
    stationsData: {
      getFullStationData: async () => records,
    },
  });
  const [series] = await service.getStationsData({
    lastSeconds: 3600,
    recordsCount: 4,
    language: "uk",
  });
  assert.equal(series.name, "Alias UK");
  // First + last verbatim, two chunk means in between.
  assert.equal(series.data.length, 4);
  assert.equal(series.data[0].batterySoc, 50);
  assert.equal(series.data[3].batterySoc, 59);
  // Charge power is averaged as absolute values.
  assert.ok(series.data[1].chargePower > 0);
});

test("station details returns null for an unknown station", async () => {
  const service = makeService();
  assert.equal(await service.getStationDetails(id(), 3600), null);
});

test("lookups mirror the legacy value/text pairs", async () => {
  const service = makeService();
  const users = await service.getLookupValues("user");
  assert.equal(users.length, 1);
  assert.equal(users[0].text, "reporter1");
  const reporters = await service.getLookupValues("reporter_user");
  assert.equal(reporters.length, 1);
  assert.deepEqual(await service.getLookupValues("bogus"), []);
  const buildings = await service.getLookupValues("building");
  assert.equal(buildings[0].text, "Home");
});

test("enabled push topics use the public shape", async () => {
  const service = makeService();
  const topics = await service.listEnabledPushTopics();
  assert.deepEqual(topics, [
    {
      key: "outages",
      name: { en: "Outages" },
      description: { en: "Outage alerts" },
    },
  ]);
});

test("registerPushDevice creates with legacy defaults and refreshes on re-register", async () => {
  const created = makeService();
  const device = await created.registerPushDevice({
    token: "tok-1",
    platform: "android",
  });
  assert.equal(device.platform, "android");
  assert.equal(device.language, "uk");
  assert.equal(device.appVersion, null);

  const existing = {
    id: id(),
    token: "tok-1",
    platform: "web",
    language: "en",
    enabled: true,
    disabledTopics: [],
    buildingIds: [],
    appVersion: "1.0",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    lastSeen: new Date("2026-01-01T00:00:00.000Z"),
  };
  const refreshing = makeService({
    pushDevices: {
      getDevice: async () => existing,
      saveDevice: async (saved: Record<string, unknown>) => ({
        ...existing,
        platform: saved.platform,
        language: saved.language,
        appVersion: saved.app_version,
        lastSeen: saved.last_seen,
      }),
    },
  });
  const refreshed = await refreshing.registerPushDevice({
    token: "tok-1",
    platform: "android",
    language: "uk",
    appVersion: "2.0",
  });
  assert.equal(refreshed.id, existing.id);
  assert.equal(refreshed.platform, "android");
  assert.equal(refreshed.appVersion, "2.0");
});

test("registerPushDevice creates new devices with legacy defaults", async () => {
  // The schema declares no Mongoose defaults, so the service must pass
  // enabled/disabled_topics/buildings explicitly; otherwise enabled-only
  // queries (getEnabledTokens, countTopicDevices) never match fresh devices.
  let saved: Record<string, unknown> | undefined;
  const service = makeService({
    pushDevices: {
      getDevice: async () => null,
      saveDevice: async (device: Record<string, unknown>) => {
        saved = device;
        return {
          id: id(),
          token: device.token as string,
          platform: device.platform as "android" | "ios" | "web",
          language: device.language as string,
          enabled: device.enabled as boolean,
          disabledTopics: (device.disabled_topics as string[]) ?? [],
          buildingIds: (device.buildings as string[]) ?? [],
          appVersion: (device.app_version as string | null) ?? null,
          createdAt: device.created_at as Date,
          lastSeen: device.last_seen as Date,
        };
      },
    },
  });
  const device = await service.registerPushDevice({
    token: "tok-new",
    platform: "ios",
  });
  assert.equal(device.enabled, true);
  assert.deepEqual(device.disabledTopics, []);
  assert.deepEqual(device.buildings, []);
  assert.equal(saved?.enabled, true);
  assert.deepEqual(saved?.disabled_topics, []);
  assert.deepEqual(saved?.buildings, []);
});

test("registerPushDevice recovers from a duplicate-key race", async () => {
  const existing = {
    id: id(),
    token: "tok-1",
    platform: "web",
    language: "en",
    enabled: true,
    disabledTopics: [],
    buildingIds: [],
    appVersion: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    lastSeen: new Date("2026-01-01T00:00:00.000Z"),
  };
  let lookups = 0;
  const service = makeService({
    pushDevices: {
      getDevice: async () => {
        lookups += 1;
        return lookups === 1 ? null : existing;
      },
      saveDevice: async (saved: Record<string, unknown>) => {
        if (saved._id === undefined) {
          throw Object.assign(new Error("E11000 duplicate key"), {
            code: 11000,
          });
        }
        return {
          ...existing,
          platform: saved.platform,
          lastSeen: saved.last_seen,
        };
      },
    },
  });
  const device = await service.registerPushDevice({
    token: "tok-1",
    platform: "android",
  });
  assert.equal(device.id, existing.id);
  assert.equal(device.platform, "android");
});

test("updatePushDeviceSubscriptions dedupes and defaults like legacy", async () => {
  const existing = {
    id: id(),
    token: "tok-1",
    platform: "android",
    language: "uk",
    enabled: false,
    disabledTopics: ["a"],
    buildingIds: [],
    appVersion: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    lastSeen: new Date("2026-01-01T00:00:00.000Z"),
  };
  const service = makeService({
    pushDevices: {
      getDevice: async () => existing,
      saveDevice: async (saved: Record<string, unknown>) => ({
        ...existing,
        enabled: saved.enabled,
        disabledTopics: saved.disabled_topics,
        buildingIds: saved.buildings,
        lastSeen: saved.last_seen,
      }),
    },
  });
  const updated = await service.updatePushDeviceSubscriptions({
    token: "tok-1",
    disabledTopics: ["b", "a", "b"],
    buildings: ["x", "x"],
  });
  assert.equal(updated?.enabled, true);
  assert.deepEqual(updated?.disabledTopics, ["b", "a"]);
  assert.deepEqual(updated?.buildings, ["x"]);

  const missing = makeService();
  assert.equal(
    await missing.updatePushDeviceSubscriptions({ token: "nope" }),
    null,
  );
  assert.equal(await missing.getPushDeviceByToken("nope"), null);
  assert.equal(await missing.unregisterPushDevice("tok-1"), true);
});

test("push devices and visit stats mirror the legacy shapes", async () => {
  const service = makeService();
  const [device] = await service.listPushDevices();
  assert.equal(device.platform, "android");
  assert.deepEqual(device.buildings, []);
  assert.equal(device.createdAt, "2026-01-01T00:00:00");
  const stats = await service.getVisitStats();
  assert.deepEqual(stats, { totalVisitors: 42, dailyVisitors: 3 });
});

test("reportGridPower inserts an observation for a known user, null otherwise", async () => {
  const inserted: Array<[string, boolean]> = [];
  const service = makeService({
    users: {
      getUser: async (name: string) =>
        name === "reporter1" ? { id: "user-1" } : null,
    },
    extData: {
      addExtData: async (userId: string, gridState: boolean) => {
        inserted.push([userId, gridState]);
        return "ext-1";
      },
    },
  });

  assert.deepEqual(await service.reportGridPower("reporter1", true), {
    id: "ext-1",
  });
  assert.deepEqual(inserted, [["user-1", true]]);
  assert.equal(await service.reportGridPower("nobody", false), null);
  assert.deepEqual(inserted, [["user-1", true]]);
});

test("processExtDevicePing upserts the device and reports state changes", async () => {
  const added: Array<Record<string, unknown>> = [];
  const updated: Array<Record<string, unknown>> = [];
  const observations: Array<[string, boolean]> = [];
  let lastGridState: boolean | null = null;
  const userId = id();
  const service = makeService({
    users: {
      getUser: async (name: string) =>
        name === "reporter1" ? { id: userId } : null,
    },
    extDevices: {
      getExtDevice: async (mac: string) =>
        mac === "AA:BB" ? { id: "dev-1" } : null,
      addDevice: async (device: Record<string, unknown>) => {
        added.push(device);
        return "dev-new";
      },
      updateDevice: async (device: Record<string, unknown>) => {
        updated.push(device);
        return String(device._id);
      },
    },
    extData: {
      getLastExtDataByUserId: async () =>
        lastGridState === null ? null : { gridState: lastGridState },
      addExtData: async (userId: string, gridState: boolean) => {
        observations.push([userId, gridState]);
        lastGridState = gridState;
        return "ext-1";
      },
    },
  });
  const ping = {
    userName: "reporter1",
    macAddress: "AA:BB",
    fwVersion: "2",
    fsVersion: "3",
    uptime: 42,
  };

  // Known device, no prior observation: state changes, observation inserted.
  assert.deepEqual(await service.processExtDevicePing(ping), {
    stateChanged: true,
  });
  assert.equal(updated.length, 1);
  assert.equal(added.length, 0);
  assert.deepEqual(observations, [[userId, true]]);

  // Already on: no new observation.
  assert.deepEqual(await service.processExtDevicePing(ping), {
    stateChanged: false,
  });
  assert.equal(observations.length, 1);

  // New device: created with the owner link.
  assert.deepEqual(
    await service.processExtDevicePing({ ...ping, macAddress: "CC:DD" }),
    { stateChanged: false },
  );
  assert.equal(added.length, 1);
  assert.equal(added[0].mac_address, "CC:DD");

  // Unknown user: null, nothing written.
  assert.equal(
    await service.processExtDevicePing({ ...ping, userName: "nobody" }),
    null,
  );
  assert.equal(updated.length, 2);
});

test("handleIncomingChatMessage mirrors the webhook outcome branches", async () => {
  const requests: Array<[string, string]> = [];
  const make = (hookEnabled: boolean, allowed: boolean) =>
    makeService({
      bots: { getIsHookEnabled: async () => hookEnabled },
      chats: {
        getIsChatAllowed: async () => allowed,
        addChatRequest: async (chatId: string, botId: string) => {
          requests.push([chatId, botId]);
        },
      },
    });
  const botId = id();

  assert.deepEqual(
    await make(false, true).handleIncomingChatMessage({ chatId: "1", botId }),
    { outcome: "ignored" },
  );
  assert.deepEqual(
    await make(true, true).handleIncomingChatMessage({ chatId: "1", botId }),
    { outcome: "allowed" },
  );
  assert.deepEqual(
    await make(true, false).handleIncomingChatMessage({ chatId: "2", botId }),
    { outcome: "requested" },
  );
  assert.deepEqual(requests, [["2", botId]]);
});

test("stampMessageLastSent stamps the message", async () => {
  const stamped: string[] = [];
  const service = makeService({
    messages: {
      setLastSent: async (id: string) => {
        stamped.push(id);
      },
    },
  });

  assert.deepEqual(await service.stampMessageLastSent("msg-1"), {
    success: true,
  });
  assert.deepEqual(stamped, ["msg-1"]);
});

test("deleteInvalidTokenDevices purges by token and reports the count", async () => {
  const purged: string[][] = [];
  const service = makeService({
    pushDevices: {
      deleteDevices: async (tokens: string[]) => {
        purged.push(tokens);
        return tokens.length;
      },
    },
  });

  assert.deepEqual(await service.deleteInvalidTokenDevices(["a", "b"]), {
    removed: 2,
  });
  assert.deepEqual(purged, [["a", "b"]]);
});

test("addVisit increments the total or the dated daily counter", async () => {
  const calls: string[] = [];
  const service = makeService({
    visits: {
      increaseTotalVisitsCounter: async () => {
        calls.push("total");
      },
      increaseDailyVisitsCounter: async (date: Date) => {
        calls.push(
          `daily:${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`,
        );
      },
    },
  });

  assert.deepEqual(await service.addVisit({ type: "total" }), {
    success: true,
  });
  assert.deepEqual(
    await service.addVisit({ type: "daily", date: "2026-01-02" }),
    {
      success: true,
    },
  );
  assert.deepEqual(calls, ["total", "daily:2026-1-2"]);
});

test("getChannelName resolves the title and falls back to the placeholder", async () => {
  const ok = makeService();
  assert.equal(await ok.getChannelName("-1001", id()), "My Channel");

  const failing = makeService({
    telegram: fakeTelegram({ chatTitle: null, chatUsername: null }),
  });
  assert.equal(
    await failing.getChannelName("-1001", id()),
    "Invalid channel identifier",
  );
});

test("getChannel rejects empty ids with the legacy 400", async () => {
  const controller = new AdminReadController({
    getChannelName: async () => "My Channel",
  } as never);
  await assert.rejects(
    () => controller.getChannel({ channelId: "", botId: "x" }),
    (error: { response?: { message?: string }; status?: number }) => {
      assert.equal(error.status, 400);
      assert.equal(
        error.response?.message,
        "channelId and botId should be specified",
      );
      return true;
    },
  );
  assert.deepEqual(
    await controller.getChannel({ channelId: "-1001", botId: "x" }),
    { channelName: "My Channel" },
  );
});

test("stations-data query validation mirrors the legacy validator", async () => {
  const controller = new AdminReadController({
    getStationsData: async () => [],
  } as never);
  const bad = async (body: unknown, message: string) => {
    await assert.rejects(
      () => controller.queryStationsData(body as StationsDataQueryDto),
      (error: { response?: { message?: string }; status?: number }) => {
        assert.equal(error.status, 400);
        assert.equal(error.response?.message, message);
        return true;
      },
    );
  };
  await bad(
    {
      lastSeconds: 60,
      startDate: "2026-01-01T00:00:00Z",
      endDate: "2026-01-02T00:00:00Z",
    },
    "Provide either lastSeconds OR startDate + endDate, not both",
  );
  await bad(
    { lastSeconds: 60, startDate: "2026-01-01T00:00:00Z" },
    "Provide either lastSeconds OR startDate + endDate, not both",
  );
  await bad(
    { startDate: "2026-01-01T00:00:00Z" },
    "Both startDate and endDate must be provided together",
  );
  await bad(
    { endDate: "2026-01-02T00:00:00Z" },
    "Both startDate and endDate must be provided together",
  );
  await bad(
    { startDate: "2026-01-02T00:00:00Z", endDate: "2026-01-01T00:00:00Z" },
    "startDate must be earlier than endDate",
  );
  await bad(
    { startDate: "2026-01-01T00:00:00Z", endDate: "2026-01-01T00:00:00Z" },
    "startDate must be earlier than endDate",
  );
  await bad({}, "You must provide either lastSeconds OR startDate + endDate");
  // Valid forms pass through.
  assert.deepEqual(await controller.queryStationsData({ lastSeconds: 60 }), []);
  assert.deepEqual(
    await controller.queryStationsData({
      startDate: "2026-01-01T00:00:00Z",
      endDate: "2026-01-02T00:00:00Z",
    }),
    [],
  );
});

test("stations-data language is restricted to en|uk by the pipe", async () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  await assert.rejects(() =>
    pipe.transform(
      { lastSeconds: 60, language: "de" },
      { type: "body", metatype: StationsDataQueryDto, data: "" },
    ),
  );
  const dto = await pipe.transform(
    { lastSeconds: 60, language: "uk" },
    { type: "body", metatype: StationsDataQueryDto, data: "" },
  );
  assert.equal(dto.language, "uk");
});

test("user by name returns the active user or null", async () => {
  const found = makeService({
    users: {
      getUser: async () => ({
        id: id(),
        name: "reporter1",
        isActive: true,
        isReporter: true,
        isAdmin: false,
        reportMode: "event" as const,
        hasApiKey: false,
        apiKey: null,
      }),
    },
  });
  const user = await found.getUserByName("reporter1");
  assert.equal(user?.name, "reporter1");
  const missing = makeService();
  assert.equal(await missing.getUserByName("nobody"), null);
});

test("reportGridPower requests a dashboard refresh after a successful report", async () => {
  const refreshRequests: [string, string][] = [];
  const refresh = {
    request: async (reason: string, requestedBy: string) => {
      refreshRequests.push([reason, requestedBy]);
      return {
        published: true,
        version: 1,
        epoch: 1,
        changed: [],
        parity: 0,
        mismatches: 0,
        coalesced: false,
      };
    },
  } as never;
  const metrics = {
    refreshNotification: () => {},
    setRefreshAcknowledgement: () => {},
    refreshNotificationError: () => {},
  } as never;

  const deps = {
    dashboard: {
      getBuildings: async () => [],
      getBuildingById: async () => null,
      getStationsByIds: async () => new Map(),
    },
    stations: {
      getAdminStations: async () => [],
      getAdminStation: async () => null,
    },
    stationConnections: { getConnectionNames: async () => new Map() },
    bots: { getBots: async () => [], getBot: async () => null },
    chats: {
      getAllowedChats: async () => [],
      getChatRequests: async () => [],
      getAllowedChat: async () => null,
      getChatRequest: async () => null,
    },
    messages: { getMessages: async () => [], getMessage: async () => null },
    extData: {
      getExtData: async () => ({
        data: [],
        paging: { page: 0, pageSize: 10, total: 0 },
      }),
      getExtDataById: async () => null,
      getLastExtDataByUserId: async () => null,
      getExtDataStatistics: async () => [],
      getLastExtDataBeforeDate: async () => null,
      addExtData: async () => "ext-1",
    },
    extDevices: {
      getAllDevices: async () => [],
      getDeviceById: async () => null,
      addDevice: async () => {},
      updateDevice: async () => {},
    },
    pushTopics: {
      getAllTopics: async () => [],
      getEnabledTopics: async () => [],
      getTopic: async () => null,
    },
    pushDevices: {
      countTopicDevices: async () => 0,
      getDevice: async () => null,
      saveDevice: async () => ({}),
      deleteDevice: async () => true,
      getAllDevices: async () => [],
    },
    stationsData: {
      getStationDataRange: async () => [],
      getFullStationData: async () => [],
      getFullStationDataRange: async () => [],
      getFullStationDataRecords: async () => [],
      getLastStationData: async () => null,
      getLastExtDataByUserIds: async () => new Map(),
      getAverageColumn: async () => 0,
      getAssumedConnectionStatus: async () => "NORMAL" as const,
    },
    visits: { getTodayStats: async () => ({ total: 0, today: 0 }) },
    users: {
      getUsers: async () => [],
      getUserById: async () => null,
      getUser: async () => ({
        id: "u1",
        name: "reporter1",
        isActive: true,
        isReporter: true,
        isAdmin: false,
        reportMode: "event" as const,
        hasApiKey: true,
        apiKey: "key-123",
      }),
    },
    schedules: { getSchedule: async () => ({}) },
    settings: {
      getAllSettings: async () => [],
      getSettingsByKeys: async () => new Map(),
      getSetting: async () => null,
      getCategories: async () => [],
      getLocalizableText: async () => ({ en: "Home" }),
      getBoolean: async () => false,
      getValue: async () => null,
      getText: async () => "",
      getInt: async (_key: string, fallback: number) => fallback,
    },
    telegram: fakeTelegram(),
  };

  const service = new AdminReadService(
    { deyeReportIntervalSeconds: 300, deyeAssumedOfflineReports: 3 } as never,
    deps.dashboard as never,
    deps.stations as never,
    deps.stationConnections as never,
    deps.bots as never,
    deps.chats as never,
    deps.messages as never,
    deps.extData as never,
    deps.extDevices as never,
    deps.pushTopics as never,
    deps.pushDevices as never,
    deps.stationsData as never,
    deps.users as never,
    deps.schedules as never,
    deps.telegram as never,
    deps.settings as never,
    deps.visits as never,
    undefined, // yasno
    refresh,
    metrics,
  );

  const result = await service.reportGridPower("reporter1", true);
  assert.deepEqual(result, { id: "ext-1" });
  assert.deepEqual(refreshRequests, [
    ["station-change", "processing-reporter-report"],
  ]);
});

test("processExtDevicePing requests a dashboard refresh on state change", async () => {
  const refreshRequests: [string, string][] = [];
  const refresh = {
    request: async (reason: string, requestedBy: string) => {
      refreshRequests.push([reason, requestedBy]);
      return {
        published: true,
        version: 1,
        epoch: 1,
        changed: [],
        parity: 0,
        mismatches: 0,
        coalesced: false,
      };
    },
  } as never;
  const metrics = {
    refreshNotification: () => {},
    setRefreshAcknowledgement: () => {},
    refreshNotificationError: () => {},
  } as never;

  const deps = {
    dashboard: {
      getBuildings: async () => [],
      getBuildingById: async () => null,
      getStationsByIds: async () => new Map(),
    },
    stations: {
      getAdminStations: async () => [],
      getAdminStation: async () => null,
    },
    stationConnections: { getConnectionNames: async () => new Map() },
    bots: { getBots: async () => [], getBot: async () => null },
    chats: {
      getAllowedChats: async () => [],
      getChatRequests: async () => [],
      getAllowedChat: async () => null,
      getChatRequest: async () => null,
    },
    messages: { getMessages: async () => [], getMessage: async () => null },
    extData: {
      getExtData: async () => ({
        data: [],
        paging: { page: 0, pageSize: 10, total: 0 },
      }),
      getExtDataById: async () => null,
      getLastExtDataByUserId: async () => null,
      getExtDataStatistics: async () => [],
      getLastExtDataBeforeDate: async () => null,
      addExtData: async () => "ext-1",
    },
    extDevices: {
      getAllDevices: async () => [],
      getDeviceById: async () => null,
      getExtDevice: async () => null,
      addDevice: async () => {},
      updateDevice: async () => {},
    },
    pushTopics: {
      getAllTopics: async () => [],
      getEnabledTopics: async () => [],
      getTopic: async () => null,
    },
    pushDevices: {
      countTopicDevices: async () => 0,
      getDevice: async () => null,
      saveDevice: async () => ({}),
      deleteDevice: async () => true,
      getAllDevices: async () => [],
    },
    stationsData: {
      getStationDataRange: async () => [],
      getFullStationData: async () => [],
      getFullStationDataRange: async () => [],
      getFullStationDataRecords: async () => [],
      getLastStationData: async () => null,
      getLastExtDataByUserIds: async () => new Map(),
      getAverageColumn: async () => 0,
      getAssumedConnectionStatus: async () => "NORMAL" as const,
    },
    visits: { getTodayStats: async () => ({ total: 0, today: 0 }) },
    users: {
      getUsers: async () => [],
      getUserById: async () => null,
      getUser: async () => ({
        id: id(),
        name: "reporter1",
        isActive: true,
        isReporter: true,
        isAdmin: false,
        reportMode: "event" as const,
        hasApiKey: true,
        apiKey: "key-123",
      }),
    },
    schedules: { getSchedule: async () => ({}) },
    settings: {
      getAllSettings: async () => [],
      getSettingsByKeys: async () => new Map(),
      getSetting: async () => null,
      getCategories: async () => [],
      getLocalizableText: async () => ({ en: "Home" }),
      getBoolean: async () => false,
      getValue: async () => null,
      getText: async () => "",
      getInt: async (_key: string, fallback: number) => fallback,
    },
    telegram: fakeTelegram(),
  };

  const service = new AdminReadService(
    { deyeReportIntervalSeconds: 300, deyeAssumedOfflineReports: 3 } as never,
    deps.dashboard as never,
    deps.stations as never,
    deps.stationConnections as never,
    deps.bots as never,
    deps.chats as never,
    deps.messages as never,
    deps.extData as never,
    deps.extDevices as never,
    deps.pushTopics as never,
    deps.pushDevices as never,
    deps.stationsData as never,
    deps.users as never,
    deps.schedules as never,
    deps.telegram as never,
    deps.settings as never,
    deps.visits as never,
    undefined, // yasno
    refresh,
    metrics,
  );

  const result = await service.processExtDevicePing({
    userName: "reporter1",
    macAddress: "AA:BB",
    fwVersion: "1",
    fsVersion: "1",
    uptime: 5,
  });
  assert.deepEqual(result, { stateChanged: true });
  assert.deepEqual(refreshRequests, [
    ["station-change", "processing-reporter-report"],
  ]);
});
