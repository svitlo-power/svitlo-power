import assert from "node:assert/strict";
import { test } from "node:test";
import { ValidationPipe } from "@nestjs/common";
import {
  CreateBotRequestDto,
  CreateMessageRequestDto,
  CreateStationConnectionRequestDto,
  CreateUserRequestDto,
  ExtDataCreateRequestDto,
  SaveBuildingRequestDto,
  SaveDashboardConfigRequestDto,
  SaveStationRequestDto,
  UpdateBotRequestDto,
  UpdateStationConnectionRequestDto,
  UpdateUserRequestDto,
} from "../src/http/admin-mutation.dto.js";
import {
  ExtDevicePingRequestDto,
  GridPowerReportRequestDto,
  IncomingChatMessageRequestDto,
  PushDeviceInvalidTokensRequestDto,
  PushDeviceRegisterRequestDto,
  PushDeviceSubscriptionsRequestDto,
  VisitAddRequestDto,
} from "../src/http/admin-read.dto.js";

/**
 * Pipe-level contract tests (#218 review): the back-end forwards
 * `model_dump(by_alias=True, mode="json")` payloads to these DTOs, and the
 * global pipe (`whitelist + forbidNonWhitelisted`) rejects unknown keys and
 * over-length values. The service-level tests bypass the pipe entirely, so
 * this file feeds the exact forwarded shapes through the same pipe
 * configuration as `main.ts`.
 */

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
});

async function passes<T>(metatype: new () => T, body: unknown): Promise<T> {
  return pipe.transform(body, {
    type: "body",
    metatype,
    data: "",
  }) as Promise<T>;
}

const OBJECT_ID = "507f1f77bcf86cd799439011";

test("building payload without read-only fields passes", async () => {
  // The exact shape the back-end forwards after stripping id/hasBoundStation.
  const dto = await passes(SaveBuildingRequestDto, {
    name: { en: "Home" },
    color: "#fff",
    enabled: true,
    order: 1,
    stationId: OBJECT_ID,
    reportUserIds: [OBJECT_ID],
  });
  assert.equal(dto.color, "#fff");
});

test("building payload with read-only fields is rejected (regression guard)", async () => {
  await assert.rejects(
    passes(SaveBuildingRequestDto, {
      id: null,
      hasBoundStation: false,
      name: { en: "Home" },
      color: "#fff",
      enabled: true,
      order: 1,
      stationId: null,
      reportUserIds: [],
    }),
  );
});

test("station save payload passes", async () => {
  // The back-end builds this payload field by field (id goes in the path).
  const dto = await passes(SaveStationRequestDto, {
    enabled: true,
    order: 2,
    batteryCapacity: 12.5,
    alias: { en: "Home" },
    dischargeTargetSoc: 15,
    chargeTargetSoc: 90,
  });
  assert.equal(dto.order, 2);
});

test("bot create/update payloads pass", async () => {
  // Exact back-end dumps: create carries token+flags, update only flags.
  await passes(CreateBotRequestDto, {
    token: "123456:ABC-DEF",
    enabled: true,
    hookEnabled: true,
  });
  await passes(UpdateBotRequestDto, { enabled: true, hookEnabled: true });
});

test("user create/update payloads pass", async () => {
  const body = {
    name: "alice",
    isActive: true,
    isReporter: false,
    reportMode: null,
  };
  await passes(CreateUserRequestDto, body);
  await passes(UpdateUserRequestDto, body);
});

test("message create payload passes", async () => {
  await passes(CreateMessageRequestDto, {
    name: "Morning",
    channelId: "-100123",
    botId: OBJECT_ID,
    messageTemplate: "hi",
    shouldSendTemplate: "0 8 * * *",
    timeoutTemplate: "",
    templateMacros: null,
    enabled: true,
    language: "uk",
    stations: [OBJECT_ID],
  });
});

test("ext-data create payload passes", async () => {
  await passes(ExtDataCreateRequestDto, {
    userId: OBJECT_ID,
    gridState: true,
    receivedAt: "2026-01-01T10:00:00.000Z",
  });
});

test("station-connection payloads pass", async () => {
  const body = {
    name: "Deye cloud",
    baseUrl: "https://eu1.deyecloud.com",
    appId: "app-1",
    appSecret: "secret-1",
    email: "admin@example.com",
    password: "password-1",
    syncStationsOnPoll: true,
  };
  await passes(CreateStationConnectionRequestDto, body);
  await passes(UpdateStationConnectionRequestDto, body);
});

test("push-device register/subscriptions payloads pass", async () => {
  await passes(PushDeviceRegisterRequestDto, {
    token: "tok-1",
    platform: "android",
    language: "uk",
    appVersion: "1.0.0",
  });
  await passes(PushDeviceSubscriptionsRequestDto, {
    token: "tok-1",
    enabled: true,
    disabledTopics: ["outages"],
    buildings: [OBJECT_ID],
  });
  await passes(PushDeviceInvalidTokensRequestDto, { tokens: ["a", "b"] });
});

test("legacy-valid over-length values pass (no invented caps)", async () => {
  // The legacy Pydantic models carry no max_length on these fields; the
  // DTOs must not invent caps that 400 previously-valid payloads.
  await passes(SaveBuildingRequestDto, {
    name: { en: "Home" },
    color: "#".padEnd(100, "f"),
    enabled: true,
    order: 1,
    stationId: null,
    reportUserIds: [],
  });
  await passes(CreateBotRequestDto, {
    token: "t".repeat(300),
    enabled: true,
    hookEnabled: true,
  });
  await passes(CreateUserRequestDto, {
    name: "u".repeat(200),
    isActive: true,
    isReporter: false,
    reportMode: null,
  });
  await passes(CreateMessageRequestDto, {
    name: "n".repeat(300),
    channelId: "-100".padEnd(100, "1"),
    botId: OBJECT_ID,
    messageTemplate: "hi",
    shouldSendTemplate: "0 8 * * *",
    timeoutTemplate: "",
    templateMacros: null,
    enabled: true,
    language: "uk-UA-x-long",
    stations: [],
  });
});

test("wrong-typed values are rejected, not coerced or crashed on", async () => {
  const stationBody = {
    enabled: true,
    order: 1,
    batteryCapacity: null,
    alias: null,
    dischargeTargetSoc: null,
    chargeTargetSoc: null,
  };
  // String where a number belongs (batteryCapacity had no validator).
  await assert.rejects(
    passes(SaveStationRequestDto, { ...stationBody, batteryCapacity: "5" }),
  );
  // Non-string alias values (legacy dict[str, str] rejects these).
  await assert.rejects(
    passes(SaveStationRequestDto, { ...stationBody, alias: { en: 5 } }),
  );
  // String where a boolean belongs.
  await assert.rejects(
    passes(SaveStationRequestDto, { ...stationBody, enabled: "true" }),
  );
  // Number inside an ObjectId array (@Matches alone would throw, not 400).
  await assert.rejects(
    passes(SaveBuildingRequestDto, {
      name: { en: "Home" },
      color: "#fff",
      enabled: true,
      order: 1,
      stationId: OBJECT_ID,
      reportUserIds: [123],
    }),
  );
  await assert.rejects(
    passes(CreateMessageRequestDto, {
      name: "Morning",
      channelId: "-100123",
      botId: OBJECT_ID,
      messageTemplate: "hi",
      shouldSendTemplate: "return true;",
      timeoutTemplate: "",
      templateMacros: null,
      enabled: true,
      language: "en",
      stations: [123],
    }),
  );
  // Number where an ObjectId string belongs.
  await assert.rejects(
    passes(CreateMessageRequestDto, {
      name: "Morning",
      channelId: "-100123",
      botId: 123,
      messageTemplate: "hi",
      shouldSendTemplate: "return true;",
      timeoutTemplate: "",
      templateMacros: null,
      enabled: true,
      language: "en",
      stations: [],
    }),
  );
});

test("enabled schedule without region/DSO/queue is rejected (legacy parity)", async () => {
  const title = { en: "Home" };
  // Disabled: nulls are fine.
  await passes(SaveDashboardConfigRequestDto, {
    title,
    outagesSchedule: {
      enable: false,
      regionId: null,
      dsoId: null,
      queue: null,
    },
  });
  // Enabled and fully configured: passes (ids as ints and as names).
  await passes(SaveDashboardConfigRequestDto, {
    title,
    outagesSchedule: {
      enable: true,
      regionId: 5,
      dsoId: "dso-name",
      queue: "1.1",
    },
  });
  // Enabled but unconfigured: legacy 422s; the pipe must reject too.
  await assert.rejects(
    passes(SaveDashboardConfigRequestDto, {
      title,
      outagesSchedule: {
        enable: true,
        regionId: null,
        dsoId: null,
        queue: null,
      },
    }),
  );
  await assert.rejects(
    passes(SaveDashboardConfigRequestDto, {
      title,
      outagesSchedule: {
        enable: true,
        regionId: 0,
        dsoId: "dso",
        queue: "1.1",
      },
    }),
  );
  await assert.rejects(
    passes(SaveDashboardConfigRequestDto, {
      title,
      outagesSchedule: {
        enable: true,
        regionId: "  ",
        dsoId: "dso",
        queue: "1.1",
      },
    }),
  );
  await assert.rejects(
    passes(SaveDashboardConfigRequestDto, {
      title,
      outagesSchedule: { enable: true, regionId: 5, dsoId: "dso", queue: " " },
    }),
  );
});

test("operational write payloads pass", async () => {
  await passes(VisitAddRequestDto, { type: "daily", date: "2026-01-02" });
  await passes(GridPowerReportRequestDto, {
    userName: "reporter1",
    gridState: true,
  });
  await passes(ExtDevicePingRequestDto, {
    userName: "reporter1",
    macAddress: "AA:BB:CC:DD:EE:FF",
    fwVersion: "1",
    fsVersion: "2",
    uptime: 42,
  });
  await passes(IncomingChatMessageRequestDto, {
    chatId: "12345",
    botId: OBJECT_ID,
  });
});
