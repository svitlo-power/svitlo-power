import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { ValidationPipe } from "@nestjs/common";
import { Types } from "mongoose";
import { AdminReadService } from "../src/http/admin-read.service.js";
import { ExtDataQueryDto } from "../src/http/admin-read.dto.js";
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
      getTopic: async () => null,
    },
    pushDevices: {
      countTopicDevices: async () => 7,
    },
    stationsData: {
      getStationDataRange: async () => [],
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
    },
    telegram: fakeTelegram(),
    ...overrides,
  };

  return new AdminReadService(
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

test("bots resolve the Telegram username and fall back to the placeholder", async () => {
  const ok = makeService();
  const [bot] = await ok.listBots();
  assert.equal(bot.name, "mybot");

  const failing = makeService({
    telegram: fakeTelegram({ botUsername: null }),
  });
  const [failed] = await failing.listBots();
  assert.equal(failed.name, "Invalid bot identifier");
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
  assert.equal(setting.created_at, "2026-01-01T00:00:00.000000");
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
    "/internal/v1/ext-data/query",
    "/internal/v1/ext-data/{id}",
    "/internal/v1/ext-devices",
    "/internal/v1/ext-devices/{id}",
    "/internal/v1/push-topics",
    "/internal/v1/push-topics/{key}",
    "/internal/v1/settings",
    "/internal/v1/settings/{key}",
    "/internal/v1/dashboard-config",
  ];
  for (const path of expected) {
    assert.ok(document.paths[path], `missing contract path ${path}`);
  }
  // Power logs is a POST query, not a GET.
  assert.ok(document.paths["/internal/v1/buildings/{id}/power-logs"].post);
  assert.ok(document.paths["/internal/v1/ext-data/query"].post);
});
