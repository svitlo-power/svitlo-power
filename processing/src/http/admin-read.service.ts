import {
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { ConfigType } from "@nestjs/config";
import {
  buildDashboardConfig,
  DASHBOARD_SETTING_KEYS,
  DEFAULT_DASHBOARD_TITLE,
  getEstimateChargeTime,
  getEstimateChargeTimeSeconds,
  getEstimateDischargeTime,
  getEstimateDischargeTimeSeconds,
  roundWatts,
  YasnoClient,
} from "@svitlo-power/shared-typescript";
import type { ChargeSource } from "@svitlo-power/shared-typescript";
import type { SystemSettingSchemaClass } from "@svitlo-power/shared-typescript/schemas";
import { processingConfig } from "../config/processing.config.js";
import { BotsRepository } from "../database/repositories/bots.repository.js";
import { ChatsRepository } from "../database/repositories/chats.repository.js";
import {
  DashboardRepository,
  toPowerEstimationStation,
} from "../database/repositories/dashboard.repository.js";
import type { StationRecord as DashboardStationRecord } from "../database/repositories/dashboard.repository.js";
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
import {
  utcMidnightOfLocalDay,
  VisitsCounterRepository,
} from "../database/repositories/visits-counter.repository.js";
import { toLinkRef } from "../database/repositories/repository.utils.js";
import { TelegramInfoService } from "../messages/delivery/telegram-info.service.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { IdentityService } from "../identity/identity.service.js";
import { RefreshCoordinator } from "../triggers/refresh-coordinator.service.js";
import type {
  ExtDataQueryDto,
  StationsDataQueryDto,
} from "./admin-read.dto.js";
import { toDataQuery } from "./ext-data-query.js";
import { formatLegacyTimestamp, formatPythonIso } from "./legacy-time.js";

function isLegacyReporterToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const [encodedHeader] = token.split(".");
  if (!encodedHeader) return false;
  try {
    const header = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf8"),
    ) as { alg?: unknown };
    return header.alg === "HS256";
  } catch {
    return false;
  }
}

const CHARGE_SOURCE_NONE: ChargeSource = "None";
const CHARGE_SOURCE_GRID: ChargeSource = "Grid";
const CHARGE_SOURCE_GENERATOR: ChargeSource = "Generator";
const CHARGE_SOURCE_RECUPERATION: ChargeSource = "Recuperation";

interface IdentityUser {
  id: string;
  name: string;
  isActive: boolean;
  roles: Array<"admin" | "reporter">;
  hasApiKey: boolean;
  usesLegacyReporterToken?: boolean;
  reportMode: "ping" | "event" | null;
}

interface IdentityUserProfile {
  id: string;
  name: string;
}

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
  private readonly logger = new Logger(AdminReadService.name);
  private readonly yasno: YasnoClient;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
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
    private readonly visits: VisitsCounterRepository,
    // Optional so Nest does not try to inject the client type; tests pass a
    // fake Yasno client explicitly.
    @Optional() yasno?: YasnoClient,
    // Optional so unit tests that construct the service positionally keep
    // working; production wiring always provides both.
    @Optional() private readonly refresh?: RefreshCoordinator,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly identity?: IdentityService,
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

  // -- Building summaries --------------------------------------------------

  /**
   * Live per-building summary, mirroring
   * `ReadOnlyDashboardService._process_building_summary` (the same computation
   * the snapshot builder already ports for the public feed).
   */
  async getBuildingsSummary(buildingIds: string[]) {
    const buildings = await this.dashboard.getBuildings(buildingIds);
    const minutes = await this.settings.getInt(
      "estimate_discharge_period_minutes",
      25,
    );
    const stationsById = await this.getStationsById(buildings);
    return Promise.all(
      buildings.map((building) =>
        this.buildBuildingSummary(
          building,
          stationsById.get(building.stationId ?? "") ?? null,
          minutes,
        ),
      ),
    );
  }

  /** Buildings with their live summary, mirroring `get_buildings_with_summary`. */
  async getBuildingsWithSummary() {
    const buildings = await this.dashboard.getBuildings();
    const minutes = await this.settings.getInt(
      "estimate_discharge_period_minutes",
      25,
    );
    const stationsById = await this.getStationsById(buildings);
    const summaries = await Promise.all(
      buildings.map((building) =>
        this.buildBuildingSummary(
          building,
          stationsById.get(building.stationId ?? "") ?? null,
          minutes,
        ),
      ),
    );
    return buildings.map((building, index) => ({
      ...summaries[index],
      name: building.name,
      color: building.color,
      hasBoundStation: building.stationId !== null,
      order: building.order,
    }));
  }

  private async getStationsById(
    buildings: { stationId: string | null }[],
  ): Promise<Map<string, DashboardStationRecord>> {
    const ids = [
      ...new Set(
        buildings
          .map((building) => building.stationId)
          .filter((id): id is string => id !== null),
      ),
    ];
    if (ids.length === 0) return new Map();
    return this.dashboard.getStationsByIds(ids);
  }

  /**
   * Live per-building summary, mirroring
   * `ReadOnlyDashboardService._process_building_summary`.
   */
  private async buildBuildingSummary(
    building: {
      id: string;
      stationId: string | null;
      reportUserIds: string[];
    },
    station: DashboardStationRecord | null,
    minutes: number,
  ) {
    const result = {
      id: building.id,
      isGridAvailable: null as boolean | null,
      gridAvailabilityPct: null as number | null,
      hasMixedReporterStates: null as boolean | null,
      isCharging: null as boolean | null,
      isDischarging: null as boolean | null,
      isOffline: null as boolean | null,
      batteryPercent: null as number | null,
      consumptionPower: null as string | null,
      batteryDischargeTime: null as string | null,
      batteryChargeTime: null as string | null,
      chargeSource: CHARGE_SOURCE_NONE as string,
      chargePower: null as number | null,
      consumptionPowerWatts: null as number | null,
      chargePowerWatts: null as number | null,
      batteryDischargeTimeSeconds: null as number | null,
      batteryChargeTimeSeconds: null as number | null,
    };

    if (building.reportUserIds.length > 0) {
      const byUser = await this.stationsData.getLastExtDataByUserIds(
        building.reportUserIds,
      );
      // Legacy gathers one entry per report user, `None` included, and the
      // percentage divides by that full count.
      const states = building.reportUserIds.map(
        (userId) => byUser.get(userId) ?? null,
      );
      const trueCount = states.filter((state) => state?.gridState).length;
      result.isGridAvailable = trueCount > 0;
      result.gridAvailabilityPct = Math.trunc(
        (trueCount / states.length) * 100,
      );
      result.hasMixedReporterStates =
        trueCount > 0 && trueCount < states.length;
    }

    if (station === null) return result;

    const stationData = await this.stationsData.getLastStationData(station.id);
    if (stationData === null) return result;

    const dischargePower = stationData.dischargePower ?? 0;
    const chargePower = stationData.chargePower ?? 0;
    const isDischarging = dischargePower > 200;
    const isCharging = chargePower * -1 > 200;

    const assumedOffline =
      (await this.stationsData.getAssumedConnectionStatus(
        station.id,
        this.config.deyeReportIntervalSeconds,
        this.config.deyeAssumedOfflineReports,
      )) === "OFFLINE";
    result.isOffline =
      station.connectionStatus === "ALL_OFFLINE" || assumedOffline;
    result.isCharging = isCharging;
    result.isDischarging = isDischarging;
    result.batteryPercent = stationData.batterySoc;

    const consumptionPowerW = stationData.consumptionPower ?? 0;
    result.consumptionPower = `${(consumptionPowerW / 1000).toFixed(2)}`;
    result.consumptionPowerWatts = roundWatts(consumptionPowerW);

    const averageConsumptionW = await this.stationsData.getAverageColumn(
      station.id,
      "consumption_power",
      new Date(Date.now() - minutes * 60_000),
      new Date(),
    );

    const batteryCapacity = station.batteryCapacity ?? 0;
    const batterySoc = stationData.batterySoc ?? 0;
    const estimationStation = toPowerEstimationStation(station);

    if (isCharging && chargePower !== 0) {
      result.chargeSource = CHARGE_SOURCE_GRID;
      const generationPower = stationData.generationPower ?? 0;
      const wirePower = stationData.wirePower ?? 0;
      if (generationPower > 0 && wirePower === 0) {
        result.chargeSource = CHARGE_SOURCE_GENERATOR;
      }
      if (generationPower === 0 && wirePower === 0) {
        result.chargeSource = CHARGE_SOURCE_RECUPERATION;
      }
      const chargePowerKw = (chargePower / 1000) * -1;
      result.batteryChargeTime = await getEstimateChargeTime(
        batteryCapacity,
        batterySoc,
        chargePowerKw,
        null,
        estimationStation,
        this.settings,
      );
      result.batteryChargeTimeSeconds = await getEstimateChargeTimeSeconds(
        batteryCapacity,
        batterySoc,
        chargePowerKw,
        null,
        estimationStation,
        this.settings,
      );
      result.chargePower = chargePowerKw;
      result.chargePowerWatts = roundWatts(chargePower * -1);
    }

    if (isDischarging && averageConsumptionW > 0) {
      result.batteryDischargeTime = await getEstimateDischargeTime(
        batteryCapacity,
        batterySoc,
        averageConsumptionW / 1000,
        null,
        estimationStation,
        this.settings,
      );
      result.batteryDischargeTimeSeconds =
        await getEstimateDischargeTimeSeconds(
          batteryCapacity,
          batterySoc,
          averageConsumptionW / 1000,
          null,
          estimationStation,
          this.settings,
        );
    }

    return result;
  }

  // -- Stations ------------------------------------------------------------

  async listStations() {
    const connectionNames = await this.stationConnections.getConnectionNames();
    const stations = await this.stations.getAdminStations(connectionNames);
    return stations.map((station) => ({
      ...station,
      lastUpdateTime: station.lastUpdateTime
        ? formatPythonIso(station.lastUpdateTime, true)
        : null,
    }));
  }

  async getStation(id: string) {
    const connectionNames = await this.stationConnections.getConnectionNames();
    const station = await this.stations.getAdminStation(id, connectionNames);
    if (station === null) return null;
    return {
      ...station,
      lastUpdateTime: station.lastUpdateTime
        ? formatPythonIso(station.lastUpdateTime, true)
        : null,
    };
  }

  // -- Stations data -------------------------------------------------------

  /**
   * Downsampled measurement series for every station, mirroring
   * `StationsService.get_stations_data` + the route's downsampling.
   */
  async getStationsData(query: StationsDataQueryDto) {
    const recordsCount = query.recordsCount ?? 250;
    const language = query.language ?? "en";
    const connectionNames = await this.stationConnections.getConnectionNames();
    const allStations = await this.stations.getAdminStations(connectionNames);
    // The legacy route reads through the repository default, which keeps
    // enabled stations only.
    const stations = allStations.filter((station) => station.enabled);
    const series = await Promise.all(
      stations.map(async (station) => {
        const records = await this.fetchStationRecords(station.id, query);
        return {
          id: station.id,
          name:
            station.stationAlias?.[language] ??
            station.stationAlias?.en ??
            station.stationName,
          data: downsampleRecords(records, recordsCount),
        };
      }),
    );
    return series;
  }

  /**
   * One station's header + full records, mirroring `get_station_details`.
   * Returns null when the station does not exist (the back-end answers 404).
   */
  async getStationDetails(stationId: string, lastSeconds: number) {
    const connectionNames = await this.stationConnections.getConnectionNames();
    const station = await this.stations.getAdminStation(
      stationId,
      connectionNames,
    );
    if (station === null) return null;
    const records = await this.stationsData.getFullStationDataRecords(
      station.id,
      lastSeconds,
    );
    return {
      station: {
        id: station.id,
        stationId: station.stationId,
        stationName: station.stationName,
        connectionStatus: station.connectionStatus,
        gridInterconnectionType: station.gridInterconnectionType,
        lastUpdateTime: station.lastUpdateTime
          ? formatPythonIso(station.lastUpdateTime, false)
          : null,
        installedCapacity: station.installedCapacity,
        batteryCapacity: station.batteryCapacity,
      },
      data: records.map((record) => ({
        ...record,
        lastUpdateTime: record.lastUpdateTime
          ? formatPythonIso(record.lastUpdateTime, false)
          : null,
      })),
      dataCount: records.length,
    };
  }

  private async fetchStationRecords(
    stationId: string,
    query: StationsDataQueryDto,
  ) {
    if (query.lastSeconds !== undefined) {
      return this.stationsData.getFullStationData(stationId, query.lastSeconds);
    }
    const start = query.startDate ? new Date(query.startDate) : null;
    const end = query.endDate ? new Date(query.endDate) : null;
    if (start === null || end === null) return [];
    return this.stationsData.getFullStationDataRange(stationId, start, end);
  }

  // -- Lookups -------------------------------------------------------------

  /**
   * `{value, text}` pairs for the admin dropdowns, mirroring
   * `LookupService.get_lookup_values`. Unknown names yield an empty list
   * (the legacy route raised `KeyError`; the proxy keeps that behaviour by
   * checking the name itself).
   */
  async getLookupValues(name: string) {
    switch (name) {
      case "building": {
        const buildings = await this.dashboard.getBuildings(undefined, true);
        return [...buildings]
          .sort((a, b) => a.order - b.order)
          .map((building) => ({
            value: building.id,
            text: building.name.en ?? building.name.uk ?? building.id,
          }));
      }
      case "message": {
        const messages = await this.messages.getMessages();
        return messages.map((message) => ({
          value: message.id,
          text: message.name ?? message.id,
        }));
      }
      case "station": {
        const connectionNames =
          await this.stationConnections.getConnectionNames();
        const stations = await this.stations.getAdminStations(connectionNames);
        return stations.map((station) => ({
          value: station.id,
          text: station.stationName ?? station.id,
        }));
      }
      case "user": {
        if (this.config.usersViaIdentity) {
          return this.identityApi().get<Array<{ value: string; text: string }>>(
            `/internal/v1/lookups/${name}`,
          );
        }
        const users = await this.users.getUsers(true);
        return users.map((user) => ({ value: user.id, text: user.name }));
      }
      case "reporter_user": {
        if (this.config.usersViaIdentity) {
          return this.identityApi().get<Array<{ value: string; text: string }>>(
            `/internal/v1/lookups/${name}`,
          );
        }
        const users = await this.users.getUsers(true);
        return users
          .filter((user) => user.isReporter)
          .map((user) => ({ value: user.id, text: user.name }));
      }
      default:
        return [];
    }
  }

  // -- Push devices --------------------------------------------------------

  /** All registered push devices, mirroring `PushService.get_all_devices`. */
  async listPushDevices() {
    const devices = await this.pushDevices.getAllDevices();
    return devices.map(toPushDeviceResponse);
  }

  /** Enabled push topics in the public shape, mirroring `get_enabled_topics`. */
  async listEnabledPushTopics() {
    const topics = await this.pushTopics.getEnabledTopics();
    return topics.map((topic) => ({
      key: topic.key,
      name: topic.name,
      description: topic.description,
    }));
  }

  /**
   * Registers (or refreshes) a device, mirroring
   * `PushService.register_device`: an unknown token creates the record with
   * `createdAt = now`; platform/language/appVersion/lastSeen always update.
   */
  async registerPushDevice(request: {
    token: string;
    platform: "android" | "ios" | "web";
    language?: string;
    appVersion?: string | null;
  }) {
    const now = new Date();
    const language = request.language ?? "uk";
    const appVersion = request.appVersion ?? null;
    const existing = await this.pushDevices.getDevice(request.token);
    if (existing === null) {
      try {
        const created = await this.pushDevices.saveDevice({
          token: request.token,
          platform: request.platform,
          language,
          // The schema declares no Mongoose defaults; without these the
          // document lacks `enabled` and enabled-only queries never match
          // a freshly registered device. Legacy model defaults apply here.
          enabled: true,
          disabled_topics: [],
          buildings: [],
          app_version: appVersion,
          created_at: now,
          last_seen: now,
        });
        return toPushDeviceResponse(created);
      } catch (error) {
        // A concurrent request inserted the same token first; update that
        // record instead, exactly as the legacy DuplicateKeyError branch.
        if (!isDuplicateKeyError(error)) throw error;
        const raced = await this.pushDevices.getDevice(request.token);
        if (raced === null) throw error;
        const updated = await this.pushDevices.saveDevice({
          _id: raced.id,
          platform: request.platform,
          language,
          app_version: appVersion,
          last_seen: now,
        });
        return toPushDeviceResponse(updated);
      }
    }
    const updated = await this.pushDevices.saveDevice({
      _id: existing.id,
      platform: request.platform,
      language,
      app_version: appVersion,
      last_seen: now,
    });
    return toPushDeviceResponse(updated);
  }

  /** One device by token, or null when unregistered. */
  async getPushDeviceByToken(token: string) {
    const device = await this.pushDevices.getDevice(token);
    return device === null ? null : toPushDeviceResponse(device);
  }

  /**
   * Updates a device's subscription state, mirroring
   * `PushService.update_subscriptions`. Returns null when unregistered.
   */
  async updatePushDeviceSubscriptions(request: {
    token: string;
    enabled?: boolean;
    disabledTopics?: string[];
    buildings?: string[];
  }) {
    const device = await this.pushDevices.getDevice(request.token);
    if (device === null) return null;
    const updated = await this.pushDevices.saveDevice({
      _id: device.id,
      enabled: request.enabled ?? true,
      disabled_topics: dedupe(request.disabledTopics ?? []),
      buildings: dedupe(request.buildings ?? []),
      last_seen: new Date(),
    });
    return toPushDeviceResponse(updated);
  }

  /** Removes a device by token. */
  async unregisterPushDevice(token: string): Promise<boolean> {
    return this.pushDevices.deleteDevice(token);
  }

  /**
   * Purges devices whose FCM tokens were rejected, mirroring the cleanup in
   * `PushService.send_to_tokens`. Returns how many rows were removed.
   */
  async deleteInvalidTokenDevices(tokens: string[]) {
    const removed = await this.pushDevices.deleteDevices(tokens);
    return { removed };
  }

  // -- Visits --------------------------------------------------------------

  /** Today's visit counters, mirroring `VisitsCounterService.get_today_stats`. */
  async getVisitStats() {
    const stats = await this.visits.getTodayStats();
    return {
      totalVisitors: stats.total,
      dailyVisitors: stats.today,
    };
  }

  /**
   * Increments a visit counter, mirroring `VisitsCounterService.add_visit`
   * (without the SSE broadcast, which stays in the back-end). The daily
   * date is the back-end-resolved ISO date; absent means today (local).
   * Both pin to UTC midnight of the calendar date — legacy Beanie stores
   * a `date` as UTC midnight, so a local-midnight parse would split one
   * calendar day into two documents whenever the process TZ is not UTC.
   */
  async addVisit(request: { type: "total" | "daily"; date?: string }) {
    if (request.type === "total") {
      await this.visits.increaseTotalVisitsCounter();
    } else {
      const date = request.date
        ? new Date(`${request.date}T00:00:00Z`)
        : utcMidnightOfLocalDay(new Date());
      await this.visits.increaseDailyVisitsCounter(date);
    }
    return { success: true };
  }

  // -- Users by name -------------------------------------------------------

  /**
   * Active user by name for the auth profile route. Returns null when no
   * active user has that name (the back-end answers 400, as legacy does).
   */
  async getUserByName(name: string) {
    if (this.config.usersViaIdentity) {
      return this.identityApi().get<IdentityUserProfile | null>(
        `/internal/v1/users/by-name/${encodeURIComponent(name)}`,
      );
    }
    const user = await this.users.getUser(name);
    if (user === null) return null;
    return { id: user.id, name: user.name };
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
    if (this.config.usersViaIdentity) {
      const users =
        await this.identityApi().get<IdentityUser[]>("/internal/v1/users");
      return users.map((user) => ({
        id: user.id,
        name: user.name,
        isActive: user.isActive,
        isReporter: user.roles.includes("reporter"),
        isAdmin: user.roles.includes("admin"),
        hasApiKey: user.hasApiKey,
        usesLegacyReporterToken: user.usesLegacyReporterToken ?? false,
        apiKey: null,
        reportMode: user.reportMode,
      }));
    }
    const users = await this.users.getUsers(true);
    return users.map((user) => ({
      id: user.id,
      name: user.name,
      isActive: user.isActive,
      isReporter: user.isReporter,
      isAdmin: user.isAdmin,
      hasApiKey: user.hasApiKey,
      usesLegacyReporterToken: isLegacyReporterToken(user.apiKey),
      apiKey: user.apiKey,
      reportMode: user.reportMode,
    }));
  }

  async getUser(id: string) {
    if (this.config.usersViaIdentity) {
      const user = await this.identityApi().get<IdentityUser | null>(
        `/internal/v1/users/${encodeURIComponent(id)}`,
      );
      if (user === null) return null;
      return {
        id: user.id,
        name: user.name,
        isActive: user.isActive,
        isReporter: user.roles.includes("reporter"),
        isAdmin: user.roles.includes("admin"),
        hasApiKey: user.hasApiKey,
        usesLegacyReporterToken: user.usesLegacyReporterToken ?? false,
        apiKey: null,
        reportMode: user.reportMode,
      };
    }
    const user = await this.users.getUserById(id);
    if (user === null) return null;
    return {
      id: user.id,
      name: user.name,
      isActive: user.isActive,
      isReporter: user.isReporter,
      isAdmin: user.isAdmin,
      hasApiKey: user.hasApiKey,
      usesLegacyReporterToken: isLegacyReporterToken(user.apiKey),
      apiKey: user.apiKey,
      reportMode: user.reportMode,
    };
  }

  // -- Bots ----------------------------------------------------------------

  async listBots() {
    const bots = await this.bots.getBots(true);
    const cache = new TelegramNameCache();
    return Promise.all(
      bots.map(async (bot) => ({
        id: bot.id,
        // The token is already in hand; no repository round-trip needed.
        name: await this.botName(bot.id, bot.token, cache),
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
      name: await this.botName(bot.id, bot.token, new TelegramNameCache()),
      token: bot.token,
      enabled: bot.enabled,
      hookEnabled: bot.hookEnabled,
    };
  }

  // -- Chats ---------------------------------------------------------------

  async listAllowedChats() {
    const chats = await this.chats.getAllowedChats();
    const cache = new TelegramNameCache();
    return Promise.all(
      chats.map(async (chat) => {
        const [chatName, botName] = await this.chatAndBotNames(
          chat.chatId,
          chat.botId,
          cache,
        );
        return {
          id: chat.id,
          chatId: chat.chatId,
          chatName,
          botId: chat.botId,
          botName,
          approveDate: formatPythonIso(chat.approveDate, true),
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
      new TelegramNameCache(),
    );
    return {
      id: chat.id,
      chatId: chat.chatId,
      chatName,
      botId: chat.botId,
      botName,
      approveDate: formatPythonIso(chat.approveDate, true),
    };
  }

  async listChatRequests() {
    const chats = await this.chats.getChatRequests();
    const cache = new TelegramNameCache();
    return Promise.all(
      chats.map(async (chat) => {
        const [chatName, botName] = await this.chatAndBotNames(
          chat.chatId,
          chat.botId,
          cache,
        );
        return {
          id: chat.id,
          chatId: chat.chatId,
          chatName,
          botId: chat.botId,
          botName,
          requestDate: formatPythonIso(chat.requestDate, true),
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
      new TelegramNameCache(),
    );
    return {
      id: chat.id,
      chatId: chat.chatId,
      chatName,
      botId: chat.botId,
      botName,
      requestDate: formatPythonIso(chat.requestDate, true),
    };
  }

  /**
   * Incoming Telegram chat message, mirroring
   * `MessageProcessorService.handle_incoming_message` minus the pong reply
   * (which stays in the back-end): a hook-disabled bot ignores the message,
   * an allowed chat is answered, anything else records a chat request.
   */
  async handleIncomingChatMessage(request: { chatId: string; botId: string }) {
    if (!(await this.bots.getIsHookEnabled(request.botId))) {
      return { outcome: "ignored" as const };
    }
    if (await this.chats.getIsChatAllowed(request.chatId, request.botId)) {
      return { outcome: "allowed" as const };
    }
    await this.chats.addChatRequest(request.chatId, request.botId);
    return { outcome: "requested" as const };
  }

  // -- Messages ------------------------------------------------------------

  /**
   * Stamps `last_sent_time` after a successful delivery, mirroring
   * `MessagesRepository.set_last_sent` (a missing message is a no-op).
   * System write: no audit row.
   */
  async stampMessageLastSent(id: string) {
    await this.messages.setLastSent(id);
    return { success: true };
  }

  async listMessages() {
    const messages = await this.messages.getMessages(true);
    const cache = new TelegramNameCache();
    return Promise.all(
      messages.map(async (message) => {
        const [channelName, botName] = await this.channelAndBotNames(
          message.channelId,
          message.botId,
          cache,
        );
        return {
          id: message.id,
          name: message.name,
          channelName,
          stations: message.stationIds,
          botName,
          lastSentTime: message.lastSentTime
            ? formatPythonIso(message.lastSentTime, true)
            : null,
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
      new TelegramNameCache(),
    );
    return {
      id: message.id,
      name: message.name,
      channelId: message.channelId,
      channelName,
      stations: message.stationIds,
      botId: message.botId,
      botName,
      lastSentTime: message.lastSentTime
        ? formatPythonIso(message.lastSentTime, true)
        : null,
      templateMacros: message.templateMacros,
      messageTemplate: message.messageTemplate,
      shouldSendTemplate: message.shouldSendTemplate,
      timeoutTemplate: message.timeoutTemplate,
      enabled: message.enabled,
      language: message.language,
      migrated: message.migrated,
    };
  }

  /**
   * Channel title for the message editor's live preview, mirroring the
   * legacy `_get_channel_name` contract: the resolved title, or
   * `"Invalid channel identifier"` on any failure.
   *
   * Note the legacy route never actually resolved a name — its sync handler
   * called the async `get_chat_info` without awaiting, so `.title` raised
   * and every call returned the placeholder. This port returns the real
   * title; the deviation is documented in the PR.
   */
  async getChannelName(channelId: string, botId: string): Promise<string> {
    const info = await this.telegram.getChatInfo(channelId, botId);
    return info?.title ?? "Invalid channel identifier";
  }

  // -- Ext data ------------------------------------------------------------

  async queryExtData(query: ExtDataQueryDto) {
    let identityUserNames: Map<string, string> | undefined;
    if (this.config.usersViaIdentity && query.sorting?.column === "user_id") {
      const users =
        await this.identityApi().get<IdentityUserProfile[]>(
          "/internal/v1/users",
        );
      identityUserNames = new Map(users.map((user) => [user.id, user.name]));
    }
    const page = await this.extData.getExtData(
      toDataQuery(query),
      identityUserNames,
    );
    return {
      ...page,
      data: page.data.map((record) => ({
        ...record,
        receivedAt: formatPythonIso(record.receivedAt, true),
      })),
    };
  }

  async getExtData(id: string) {
    const record = await this.extData.getExtDataById(id);
    if (record === null) return null;
    return {
      ...record,
      receivedAt: formatPythonIso(record.receivedAt, true),
    };
  }

  /**
   * Reporter grid-power report, mirroring `ExtDataService.add_ext_data`:
   * resolve the (active) user by name and insert an observation stamped
   * now. Returns null when the user is unknown — the back-end maps that to
   * its legacy 500. The `ext_data_updated` broadcast stays in the back-end;
   * the snapshot rebuild is in-process since Phase 6.2c (#225).
   */
  async reportGridPower(userName: string, gridState: boolean) {
    const user = this.config.usersViaIdentity
      ? await this.identityApi().get<IdentityUserProfile | null>(
          `/internal/v1/users/by-name/${encodeURIComponent(userName)}`,
        )
      : await this.users.getUser(userName);
    if (user === null) return null;
    const id = await this.extData.addExtData(user.id, gridState, new Date());
    void this.refreshDashboard("station-change");
    return { id };
  }

  /**
   * Rebuilds the dashboard snapshot after a write that feeds it.
   *
   * Fire-and-forget by design, mirroring the in-process jobs: the write has
   * already landed, so a failed rebuild must not fail the report — the
   * reconciliation cron still converges the snapshot. The outcome is
   * recorded like the jobs do: `no-lease` (a standby) is not an error, any
   * other unpublished result is.
   */
  private async refreshDashboard(reason: string): Promise<void> {
    if (!this.refresh) return;
    this.metrics?.refreshNotification(reason);
    try {
      const result = await this.refresh.request(
        reason,
        "processing-reporter-report",
      );
      if (result.published) {
        this.metrics?.setRefreshAcknowledgement(
          result.version,
          Date.now() / 1000,
        );
      } else if (result.reason !== "no-lease") {
        this.metrics?.refreshNotificationError(reason);
      }
    } catch (error) {
      this.metrics?.refreshNotificationError(reason);
      this.logger.warn(
        `Reporter report dashboard refresh (${reason}) failed: ${(error as Error).message}`,
      );
    }
  }

  // -- Ext devices ---------------------------------------------------------

  async listExtDevices() {
    const devices = await this.extDevices.getAllDevices();
    return Promise.all(
      devices.map(async (device) => ({
        ...device,
        updatedAt: device.updatedAt
          ? formatPythonIso(device.updatedAt, true)
          : null,
        gridState: await this.latestGridState(device.userId),
      })),
    );
  }

  async getExtDevice(id: string) {
    const device = await this.extDevices.getDeviceById(id);
    if (device === null) return null;
    return {
      ...device,
      updatedAt: device.updatedAt
        ? formatPythonIso(device.updatedAt, true)
        : null,
      gridState: await this.latestGridState(device.userId),
    };
  }

  /**
   * ESP32 device ping, mirroring `ExtDeviceService.process_ping_request`
   * (minus the broadcasts, which stay in the back-end): resolve the user,
   * upsert the device by MAC, then apply the active grid-state transition —
   * an observation is inserted only when the state actually changes.
   * Returns null for an unknown user; otherwise whether the state changed.
   */
  async processExtDevicePing(request: {
    userName: string;
    macAddress: string;
    fwVersion: string;
    fsVersion: string;
    uptime: number;
  }) {
    const user = this.config.usersViaIdentity
      ? await this.identityApi().get<IdentityUserProfile | null>(
          `/internal/v1/users/by-name/${encodeURIComponent(request.userName)}`,
        )
      : await this.users.getUser(request.userName);
    if (user === null) return null;

    const now = new Date();
    const existing = await this.extDevices.getExtDevice(request.macAddress);
    if (existing === null) {
      await this.extDevices.addDevice({
        mac_address: request.macAddress,
        fw_version: request.fwVersion,
        fs_version: request.fsVersion,
        uptime: request.uptime,
        updated_at: now,
        // DBRef shape, as Beanie stores a Link (bare ObjectIds do not
        // resolve on fetch_links reads).
        user: toLinkRef("users", user.id),
      } as never);
    } else {
      await this.extDevices.updateDevice({
        _id: existing.id,
        fw_version: request.fwVersion,
        fs_version: request.fsVersion,
        uptime: request.uptime,
        updated_at: now,
      });
    }

    const last = await this.extData.getLastExtDataByUserId(user.id);
    const stateChanged = last === null || last.gridState === false;
    if (stateChanged) {
      await this.extData.addExtData(user.id, true, now);
      void this.refreshDashboard("station-change");
    }
    return { stateChanged };
  }

  private identityApi(): IdentityService {
    if (!this.identity) {
      throw new ServiceUnavailableException("Identity client is not available");
    }
    return this.identity;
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

  /**
   * Bot name for the bots surface. The legacy `BotsService.get_bots`
   * initializes `"Invalid bot token"` and only overwrites it on a successful
   * `getMe`, so that is the placeholder here — unlike chats/messages, which
   * use `"Invalid bot identifier"`.
   */
  private async botName(
    botId: string | null,
    token: string | null | undefined,
    cache: TelegramNameCache,
  ): Promise<string> {
    const info = await cache.botInfo(botId, token, (id, tok) =>
      this.telegram.getBotInfo(id, tok),
    );
    return info?.username ?? "Invalid bot token";
  }

  private async chatAndBotNames(
    chatId: string | null,
    botId: string | null,
    cache: TelegramNameCache,
  ): Promise<[string, string]> {
    const [chatInfo, botInfo] = await Promise.all([
      cache.chatInfo(chatId, botId, (id, b) =>
        this.telegram.getChatInfo(id, b),
      ),
      cache.botInfo(botId, undefined, (id, tok) =>
        this.telegram.getBotInfo(id, tok),
      ),
    ]);
    const chatName =
      chatInfo?.username ?? chatInfo?.title ?? "Invalid chat identifier";
    const botName = botInfo?.username ?? "Invalid bot identifier";
    return [chatName, botName];
  }

  private async channelAndBotNames(
    channelId: string | null,
    botId: string | null,
    cache: TelegramNameCache,
  ): Promise<[string, string]> {
    const [chatInfo, botInfo] = await Promise.all([
      cache.chatInfo(channelId, botId, (id, b) =>
        this.telegram.getChatInfo(id, b),
      ),
      cache.botInfo(botId, undefined, (id, tok) =>
        this.telegram.getBotInfo(id, tok),
      ),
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

/** `PushDeviceResponse` wire shape (naive-UTC timestamps, as legacy). */
function toPushDeviceResponse(device: {
  id: string;
  platform: string;
  language: string;
  enabled: boolean;
  disabledTopics: string[];
  buildingIds: string[];
  appVersion: string | null;
  createdAt: Date;
  lastSeen: Date;
}) {
  return {
    id: device.id,
    platform: device.platform,
    language: device.language,
    enabled: device.enabled,
    disabledTopics: device.disabledTopics,
    buildings: device.buildingIds,
    appVersion: device.appVersion,
    createdAt: formatPythonIso(device.createdAt, false),
    lastSeen: formatPythonIso(device.lastSeen, false),
  };
}

/** Order-preserving dedupe, mirroring `list(dict.fromkeys(...))`. */
function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

type BotInfoLoader = (
  botId: string | null,
  token?: string | null,
) => Promise<{ username: string | null } | null>;
type ChatInfoLoader = (
  chatId: string | null,
  botId: string | null,
) => Promise<{ title: string | null; username: string | null } | null>;

/**
 * Per-request memo for Telegram name lookups.
 *
 * Admin lists resolve names for many rows that often share one bot (and
 * sometimes one chat); without dedup each row costs a `getMe`/`getChat`
 * HTTP call plus a bot-token repository lookup. The cache stores the
 * in-flight promise, so concurrent rows share a single call. A fresh
 * instance per top-level read keeps it request-scoped — no stale names
 * across requests.
 */
class TelegramNameCache {
  private readonly bots = new Map<string, Promise<unknown>>();
  private readonly chats = new Map<string, Promise<unknown>>();

  botInfo(
    botId: string | null,
    token: string | null | undefined,
    load: BotInfoLoader,
  ): Promise<{ username: string | null } | null> {
    const key = botId ?? "";
    let pending = this.bots.get(key);
    if (pending === undefined) {
      pending = load(botId, token);
      this.bots.set(key, pending);
    }
    return pending as Promise<{ username: string | null } | null>;
  }

  chatInfo(
    chatId: string | null,
    botId: string | null,
    load: ChatInfoLoader,
  ): Promise<{ title: string | null; username: string | null } | null> {
    const key = `${chatId ?? ""}|${botId ?? ""}`;
    let pending = this.chats.get(key);
    if (pending === undefined) {
      pending = load(chatId, botId);
      this.chats.set(key, pending);
    }
    return pending as Promise<{
      title: string | null;
      username: string | null;
    } | null>;
  }
}

interface DownsamplePoint {
  batterySoc: number | null;
  dischargePower: number | null;
  chargePower: number | null;
  consumptionPower: number | null;
  lastUpdateTime: Date | null;
}

/**
 * Downsamples a measurement series to at most `maxRecords` points, mirroring
 * the legacy route's `downsample_data`: first/last records verbatim, chunk
 * means in between (charge power averaged as absolute values), timestamps
 * spread evenly across the window.
 */
function downsampleRecords(
  records: DownsamplePoint[],
  maxRecords: number,
): {
  batterySoc: number | null;
  dischargePower: number;
  chargePower: number;
  consumptionPower: number;
  date: string;
}[] {
  const toPoint = (record: DownsamplePoint) => ({
    batterySoc: record.batterySoc,
    dischargePower: record.dischargePower ?? 0,
    chargePower: record.chargePower === null ? 0 : Math.abs(record.chargePower),
    consumptionPower: record.consumptionPower ?? 0,
    date: formatPythonIso(record.lastUpdateTime ?? new Date(0), true),
  });

  if (!maxRecords || records.length <= maxRecords) {
    return records.map(toPoint);
  }

  const result: ReturnType<typeof toPoint>[] = [toPoint(records[0])];
  const nSegments = maxRecords - 2;
  if (nSegments <= 0) {
    return [toPoint(records[0]), toPoint(records[records.length - 1])];
  }

  const chunkSize = records.length / nSegments;
  const startTime = records[0].lastUpdateTime?.getTime() ?? 0;
  const endTime = records[records.length - 1].lastUpdateTime?.getTime() ?? 0;
  const totalDuration = endTime - startTime;

  for (let i = 0; i < nSegments; i++) {
    const startIdx = Math.floor(i * chunkSize);
    const endIdx = Math.floor((i + 1) * chunkSize);
    const chunk = records.slice(startIdx, endIdx);
    if (chunk.length === 0) continue;
    const mean = (pick: (r: DownsamplePoint) => number | null) =>
      chunk.reduce((sum, r) => sum + (pick(r) ?? 0), 0) / chunk.length;
    result.push({
      batterySoc: mean((r) => r.batterySoc),
      dischargePower: mean((r) => r.dischargePower),
      chargePower: mean((r) =>
        r.chargePower === null ? 0 : Math.abs(r.chargePower),
      ),
      consumptionPower: mean((r) => r.consumptionPower),
      date: formatPythonIso(
        new Date(startTime + ((i + 1) * totalDuration) / (nSegments + 1)),
        true,
      ),
    });
  }

  result.push(toPoint(records[records.length - 1]));
  return result;
}
