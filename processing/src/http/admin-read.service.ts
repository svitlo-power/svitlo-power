import { Injectable, Optional } from "@nestjs/common";
import {
  buildDashboardConfig,
  DASHBOARD_SETTING_KEYS,
  DEFAULT_DASHBOARD_TITLE,
  YasnoClient,
} from "@svitlo-power/shared-typescript";
import type { SystemSettingSchemaClass } from "@svitlo-power/shared-typescript/schemas";
import { BotsRepository } from "../database/repositories/bots.repository.js";
import { ChatsRepository } from "../database/repositories/chats.repository.js";
import { DashboardRepository } from "../database/repositories/dashboard.repository.js";
import { ExtDataRepository } from "../database/repositories/ext-data.repository.js";
import { ExtDevicesRepository } from "../database/repositories/ext-devices.repository.js";
import { MessagesRepository } from "../database/repositories/messages.repository.js";
import { OutagesScheduleRepository } from "../database/repositories/outages-schedule.repository.js";
import { PushDevicesRepository } from "../database/repositories/push-devices.repository.js";
import { PushTopicsRepository } from "../database/repositories/push-topics.repository.js";
import { SettingsRepository } from "../database/repositories/settings.repository.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import { StationsDataRepository } from "../database/repositories/stations-data.repository.js";
import { StationsRepository } from "../database/repositories/stations.repository.js";
import { UsersRepository } from "../database/repositories/users.repository.js";
import { TelegramInfoService } from "../messages/delivery/telegram-info.service.js";
import type { ExtDataQueryDto } from "./admin-read.dto.js";
import { toDataQuery } from "./ext-data-query.js";

/**
 * Admin read enrichment for Phase 6.2a (#217).
 *
 * The Processing returns the same enriched shapes the legacy Python services
 * build, so the back-end proxy can forward the payload unchanged:
 *
 * - bots, chats and messages resolve Telegram bot/chat names, falling back to
 *   the legacy `"Invalid … identifier"` placeholders;
 * - stations resolve `connectionName` from the Deye connections;
 * - ext-devices resolve the owner's latest grid state;
 * - push topics resolve the subscriber count.
 *
 * Enrichment failures degrade to the placeholder, exactly as the legacy
 * services do — a read never fails because Telegram is unreachable.
 */
@Injectable()
export class AdminReadService {
  private readonly yasno: YasnoClient;

  constructor(
    private readonly dashboard: DashboardRepository,
    private readonly stations: StationsRepository,
    private readonly stationConnections: StationConnectionsRepository,
    private readonly bots: BotsRepository,
    private readonly chats: ChatsRepository,
    private readonly messages: MessagesRepository,
    private readonly extData: ExtDataRepository,
    private readonly extDevices: ExtDevicesRepository,
    private readonly pushTopics: PushTopicsRepository,
    private readonly pushDevices: PushDevicesRepository,
    private readonly stationsData: StationsDataRepository,
    private readonly users: UsersRepository,
    private readonly schedules: OutagesScheduleRepository,
    private readonly telegram: TelegramInfoService,
    private readonly settings: SettingsRepository,
    // Optional so Nest does not try to inject the client type; tests pass a
    // fake Yasno client explicitly.
    @Optional() yasno?: YasnoClient,
  ) {
    this.yasno = yasno ?? new YasnoClient();
  }

  // -- Buildings -----------------------------------------------------------

  async listBuildings(all = false) {
    const buildings = await this.dashboard.getBuildings(undefined, all);
    return buildings.map((building) => ({
      id: building.id,
      name: building.name,
      color: building.color,
      hasBoundStation: building.stationId !== null,
      order: building.order,
      stationId: building.stationId,
      reportUserIds: building.reportUserIds,
      enabled: building.enabled,
    }));
  }

  async getBuilding(id: string) {
    const building = await this.dashboard.getBuildingById(id);
    if (building === null) return null;
    return {
      id: building.id,
      name: building.name,
      color: building.color,
      hasBoundStation: building.stationId !== null,
      order: building.order,
      stationId: building.stationId,
      reportUserIds: building.reportUserIds,
      enabled: building.enabled,
    };
  }

  // -- Stations ------------------------------------------------------------

  async listStations() {
    const connectionNames = await this.stationConnections.getConnectionNames();
    return this.stations.getAdminStations(connectionNames);
  }

  async getStation(id: string) {
    const connectionNames = await this.stationConnections.getConnectionNames();
    return this.stations.getAdminStation(id, connectionNames);
  }

  // -- Outage schedules (Yasno lookups) ------------------------------------

  async listRegions() {
    return this.yasno.fetchRegions();
  }

  async listProviders(region: string) {
    return this.yasno.fetchProvidersForRegion(region);
  }

  async listQueues(regionId: number, dsoId: number) {
    return this.yasno.fetchQueues(regionId, dsoId);
  }

  async getSchedule(queue: string) {
    const schedule = await this.schedules.getSchedule(queue);
    return schedule[queue] ?? null;
  }

  // -- Users ---------------------------------------------------------------

  async listUsers() {
    const users = await this.users.getUsers(true);
    return users.map((user) => ({
      id: user.id,
      name: user.name,
      isActive: user.isActive,
      isReporter: user.isReporter,
      isAdmin: user.isAdmin,
      apiKey: user.apiKey,
      reportMode: user.reportMode,
    }));
  }

  async getUser(id: string) {
    const user = await this.users.getUserById(id);
    if (user === null) return null;
    return {
      id: user.id,
      name: user.name,
      isActive: user.isActive,
      isReporter: user.isReporter,
      isAdmin: user.isAdmin,
      apiKey: user.apiKey,
      reportMode: user.reportMode,
    };
  }

  // -- Bots ----------------------------------------------------------------

  async listBots() {
    const bots = await this.bots.getBots(true);
    return Promise.all(
      bots.map(async (bot) => ({
        id: bot.id,
        name: await this.botName(bot.id),
        token: bot.token,
        enabled: bot.enabled,
        hookEnabled: bot.hookEnabled,
      })),
    );
  }

  async getBot(id: string) {
    const bot = await this.bots.getBot(id);
    if (bot === null) return null;
    return {
      id: bot.id,
      name: await this.botName(bot.id),
      token: bot.token,
      enabled: bot.enabled,
      hookEnabled: bot.hookEnabled,
    };
  }

  // -- Chats ---------------------------------------------------------------

  async listAllowedChats() {
    const chats = await this.chats.getAllowedChats();
    return Promise.all(
      chats.map(async (chat) => {
        const [chatName, botName] = await this.chatAndBotNames(
          chat.chatId,
          chat.botId,
        );
        return {
          id: chat.id,
          chatId: chat.chatId,
          chatName,
          botId: chat.botId,
          botName,
          approveDate: chat.approveDate,
        };
      }),
    );
  }

  async getAllowedChat(id: string) {
    const chat = await this.chats.getAllowedChat(id);
    if (chat === null) return null;
    const [chatName, botName] = await this.chatAndBotNames(
      chat.chatId,
      chat.botId,
    );
    return {
      id: chat.id,
      chatId: chat.chatId,
      chatName,
      botId: chat.botId,
      botName,
      approveDate: chat.approveDate,
    };
  }

  async listChatRequests() {
    const chats = await this.chats.getChatRequests();
    return Promise.all(
      chats.map(async (chat) => {
        const [chatName, botName] = await this.chatAndBotNames(
          chat.chatId,
          chat.botId,
        );
        return {
          id: chat.id,
          chatId: chat.chatId,
          chatName,
          botId: chat.botId,
          botName,
          requestDate: chat.requestDate,
        };
      }),
    );
  }

  async getChatRequest(id: string) {
    const chat = await this.chats.getChatRequest(id);
    if (chat === null) return null;
    const [chatName, botName] = await this.chatAndBotNames(
      chat.chatId,
      chat.botId,
    );
    return {
      id: chat.id,
      chatId: chat.chatId,
      chatName,
      botId: chat.botId,
      botName,
      requestDate: chat.requestDate,
    };
  }

  // -- Messages ------------------------------------------------------------

  async listMessages() {
    const messages = await this.messages.getMessages(true);
    return Promise.all(
      messages.map(async (message) => {
        const [channelName, botName] = await this.channelAndBotNames(
          message.channelId,
          message.botId,
        );
        return {
          id: message.id,
          name: message.name,
          channelName,
          stations: message.stationIds,
          botName,
          lastSentTime: message.lastSentTime,
          enabled: message.enabled,
          migrated: message.migrated,
        };
      }),
    );
  }

  async getMessage(id: string) {
    const message = await this.messages.getMessage(id);
    if (message === null) return null;
    const [channelName, botName] = await this.channelAndBotNames(
      message.channelId,
      message.botId,
    );
    return {
      id: message.id,
      name: message.name,
      channelId: message.channelId,
      channelName,
      stations: message.stationIds,
      botId: message.botId,
      botName,
      lastSentTime: message.lastSentTime,
      templateMacros: message.templateMacros,
      messageTemplate: message.messageTemplate,
      shouldSendTemplate: message.shouldSendTemplate,
      timeoutTemplate: message.timeoutTemplate,
      enabled: message.enabled,
      language: message.language,
      migrated: message.migrated,
    };
  }

  // -- Ext data ------------------------------------------------------------

  async queryExtData(query: ExtDataQueryDto) {
    return this.extData.getExtData(toDataQuery(query));
  }

  async getExtData(id: string) {
    return this.extData.getExtDataById(id);
  }

  // -- Ext devices ---------------------------------------------------------

  async listExtDevices() {
    const devices = await this.extDevices.getAllDevices();
    return Promise.all(
      devices.map(async (device) => ({
        ...device,
        gridState: await this.latestGridState(device.userId),
      })),
    );
  }

  async getExtDevice(id: string) {
    const device = await this.extDevices.getDeviceById(id);
    if (device === null) return null;
    return {
      ...device,
      gridState: await this.latestGridState(device.userId),
    };
  }

  // -- Push topics ---------------------------------------------------------

  async listPushTopics() {
    const topics = await this.pushTopics.getAllTopics();
    return Promise.all(
      topics.map(async (topic) => ({
        ...topic,
        subscribers: await this.pushDevices.countTopicDevices(topic.key),
      })),
    );
  }

  async getPushTopic(key: string) {
    const topic = await this.pushTopics.getTopic(key);
    if (topic === null) return null;
    return {
      ...topic,
      subscribers: await this.pushDevices.countTopicDevices(topic.key),
    };
  }

  // -- Power logs ----------------------------------------------------------

  async getPowerLogs(buildingId: string, start: Date, end: Date) {
    const building = await this.dashboard.getBuildingById(buildingId);
    if (building === null || building.reportUserIds.length === 0) {
      return null;
    }

    const [recordsByUser, lastBeforeByUser] = await Promise.all([
      Promise.all(
        building.reportUserIds.map((userId) =>
          this.extData.getExtDataStatistics(userId, start, end),
        ),
      ),
      Promise.all(
        building.reportUserIds.map((userId) =>
          this.extData.getLastExtDataBeforeDate(userId, start),
        ),
      ),
    ]);

    const totalGeneratorSeconds = building.stationId
      ? await this.computeGeneratorSeconds(building.stationId, start, end)
      : 0;

    type PowerEvent = {
      timestamp: Date;
      userIdx: number;
      gridState: boolean;
      synthetic?: boolean;
    };
    const events: PowerEvent[] = [];
    recordsByUser.forEach((records, userIdx) => {
      for (const record of records) {
        events.push({
          timestamp: new Date(record.receivedAt),
          userIdx,
          gridState: record.gridState,
        });
      }
    });

    const durationSeconds = (end.getTime() - start.getTime()) / 1000;

    if (events.length === 0) {
      const initialState = lastBeforeByUser.some(
        (last) => last !== null && last.gridState,
      );
      return {
        periods: [
          {
            startTime: start.toISOString(),
            endTime: end.toISOString(),
            isAvailable: initialState,
            durationSeconds: Math.trunc(durationSeconds),
          },
        ],
        totalAvailableSeconds: initialState ? Math.trunc(durationSeconds) : 0,
        totalUnavailableSeconds: initialState ? 0 : Math.trunc(durationSeconds),
        totalGeneratorSeconds,
        totalSeconds: Math.trunc(durationSeconds),
      };
    }

    events.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

    const reporterStates = lastBeforeByUser.map(
      (last) => last !== null && last.gridState,
    );

    if (events[0].timestamp.getTime() > start.getTime()) {
      events.unshift({
        timestamp: start,
        userIdx: -1,
        gridState: reporterStates.some(Boolean),
        synthetic: true,
      });
    }

    const periods: {
      startTime: string;
      endTime: string;
      isAvailable: boolean;
      durationSeconds: number;
    }[] = [];
    let totalAvailable = 0;
    let totalUnavailable = 0;
    let currentTime = start;
    let currentState = reporterStates.some(Boolean);

    for (const event of events) {
      if (event.userIdx >= 0) {
        reporterStates[event.userIdx] = event.gridState;
      }
      const newState = reporterStates.some(Boolean);
      if (
        newState !== currentState ||
        event.timestamp.getTime() === start.getTime()
      ) {
        if (event.timestamp.getTime() > currentTime.getTime()) {
          const delta =
            (event.timestamp.getTime() - currentTime.getTime()) / 1000;
          periods.push({
            startTime: currentTime.toISOString(),
            endTime: event.timestamp.toISOString(),
            isAvailable: currentState,
            durationSeconds: Math.trunc(delta),
          });
          if (currentState) totalAvailable += delta;
          else totalUnavailable += delta;
        }
        currentTime = event.timestamp;
        currentState = newState;
      }
    }

    if (currentTime.getTime() < end.getTime()) {
      const delta = (end.getTime() - currentTime.getTime()) / 1000;
      periods.push({
        startTime: currentTime.toISOString(),
        endTime: end.toISOString(),
        isAvailable: currentState,
        durationSeconds: Math.trunc(delta),
      });
      if (currentState) totalAvailable += delta;
      else totalUnavailable += delta;
    }

    return {
      periods,
      totalAvailableSeconds: Math.trunc(totalAvailable),
      totalUnavailableSeconds: Math.trunc(totalUnavailable),
      totalGeneratorSeconds,
      totalSeconds: Math.trunc(totalAvailable + totalUnavailable),
    };
  }

  private async computeGeneratorSeconds(
    stationId: string,
    start: Date,
    end: Date,
  ): Promise<number> {
    const data = await this.stationsData.getStationDataRange(
      stationId,
      start,
      end,
    );
    if (data.length <= 1) return 0;
    let total = 0;
    for (let i = 1; i < data.length; i += 1) {
      const prev = data[i - 1];
      const curr = data[i];
      if (
        (prev.chargePower ?? 0) * -1 > 200 &&
        (prev.generationPower ?? 0) > 0 &&
        (prev.wirePower ?? 0) === 0 &&
        prev.lastUpdateTime !== null &&
        curr.lastUpdateTime !== null
      ) {
        total +=
          (new Date(curr.lastUpdateTime).getTime() -
            new Date(prev.lastUpdateTime).getTime()) /
          1000;
      }
    }
    return Math.trunc(total);
  }

  // -- Settings ------------------------------------------------------------

  /**
   * Settings grouped by category, mirroring
   * `SettingsService.get_settings_grouped_by_category`.
   *
   * A setting without a category, or pointing at a missing category, throws
   * exactly as the legacy service does (the route answers 500); silently
   * dropping it would hide data corruption from the admin UI.
   */
  async listSettings(keys?: string[]) {
    const settings =
      keys !== undefined && keys.length > 0
        ? [...(await this.settings.getSettingsByKeys(keys)).values()]
        : await this.settings.getAllSettings();
    const categories = await this.settings.getCategories();
    const categoriesById = new Map(
      categories.map((category) => [category.id, category]),
    );

    const grouped: Record<
      string,
      {
        id: string;
        label: Record<string, string>;
        settings: ReturnType<typeof toSettingResponse>[];
      }
    > = {};
    for (const setting of settings) {
      if (!setting.category_id) {
        throw new Error(`Setting '${setting.key}' has no category reference`);
      }
      const categoryId = String(setting.category_id);
      const category = categoriesById.get(categoryId);
      if (category === undefined) {
        throw new Error(
          `Setting '${setting.key}' references missing category '${categoryId}'`,
        );
      }
      grouped[categoryId] ??= {
        id: categoryId,
        label: category.label,
        settings: [],
      };
      grouped[categoryId].settings.push(toSettingResponse(setting));
    }
    return { categories: grouped };
  }

  /** One setting by key, or null when absent. */
  async getSetting(key: string) {
    const setting = await this.settings.getSetting(key);
    return setting === null ? null : toSettingResponse(setting);
  }

  // -- Dashboard config ------------------------------------------------------

  /**
   * Dashboard config from settings, mirroring
   * `ReadOnlyDashboardService.get_config` via the shared
   * {@link buildDashboardConfig} the snapshot builder uses.
   */
  async getDashboardConfig() {
    const [title, enabled, region, dso, queue] = await Promise.all([
      this.settings.getLocalizableText(
        DASHBOARD_SETTING_KEYS.title,
        DEFAULT_DASHBOARD_TITLE,
      ),
      this.settings.getBoolean(
        DASHBOARD_SETTING_KEYS.outagesScheduleEnabled,
        false,
      ),
      this.settings.getValue(
        DASHBOARD_SETTING_KEYS.outagesScheduleRegion,
        null,
      ),
      this.settings.getValue(DASHBOARD_SETTING_KEYS.outagesScheduleDso, null),
      this.settings.getText(DASHBOARD_SETTING_KEYS.outagesScheduleQueue, ""),
    ]);
    return buildDashboardConfig({ title, enabled, region, dso, queue });
  }

  // -- Telegram name helpers -------------------------------------------------

  private async botName(botId: string | null): Promise<string> {
    const info = await this.telegram.getBotInfo(botId);
    return info?.username ?? "Invalid bot identifier";
  }

  private async chatAndBotNames(
    chatId: string | null,
    botId: string | null,
  ): Promise<[string, string]> {
    const [chatInfo, botInfo] = await Promise.all([
      this.telegram.getChatInfo(chatId, botId),
      this.telegram.getBotInfo(botId),
    ]);
    const chatName =
      chatInfo?.username ?? chatInfo?.title ?? "Invalid chat identifier";
    const botName = botInfo?.username ?? "Invalid bot identifier";
    return [chatName, botName];
  }

  private async channelAndBotNames(
    channelId: string | null,
    botId: string | null,
  ): Promise<[string, string]> {
    const [chatInfo, botInfo] = await Promise.all([
      this.telegram.getChatInfo(channelId, botId),
      this.telegram.getBotInfo(botId),
    ]);
    const channelName = chatInfo?.title ?? "Invalid channel identifier";
    const botName = botInfo?.username ?? "Invalid bot identifier";
    return [channelName, botName];
  }

  private async latestGridState(
    userId: string | null,
  ): Promise<boolean | null> {
    if (userId === null) return null;
    const last = await this.extData.getLastExtDataByUserId(userId);
    return last === null ? null : last.gridState;
  }
}

/**
 * Mirrors `SettingResponse.from_model`: snake_case keys, ISO timestamps
 * (empty string when unset), and a hard failure on a missing category.
 */
function toSettingResponse(setting: SystemSettingSchemaClass) {
  if (!setting.category_id) {
    throw new Error(`Setting '${setting.key}' has no category reference`);
  }
  return {
    key: setting.key,
    label: setting.label ?? {},
    description: setting.description ?? {},
    setting_type: setting.setting_type,
    default_value: setting.default_value ?? null,
    value: setting.value ?? null,
    validation: setting.validation ?? null,
    editable: setting.editable ?? true,
    category_id: String(setting.category_id),
    created_at: formatLegacyTimestamp(setting.created_at),
    updated_at: formatLegacyTimestamp(setting.updated_at),
  };
}

/**
 * Naive-UTC `datetime.isoformat()` shape: `YYYY-MM-DDTHH:mm:ss.ffffff`.
 *
 * The legacy timestamps carry no zone suffix and six fractional digits;
 * matching that keeps the proxied payload byte-identical to the legacy one.
 */
function formatLegacyTimestamp(
  value: Date | string | null | undefined,
): string {
  if (value === null || value === undefined) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const base = date.toISOString().slice(0, -1); // drop the trailing Z
  return `${base}000`;
}
