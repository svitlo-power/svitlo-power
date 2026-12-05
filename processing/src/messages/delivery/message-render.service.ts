import { Inject, Injectable } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../../config/processing.config.js";
import { DashboardRepository } from "../../database/repositories/dashboard.repository.js";
import { MessagesRepository } from "../../database/repositories/messages.repository.js";
import type { MessageRecord } from "../../database/repositories/messages.repository.js";
import { StationsDataRepository } from "../../database/repositories/stations-data.repository.js";
import { SettingsRepository } from "../../database/repositories/settings.repository.js";
import type { RequestResolverContext } from "../generator/context.js";
import {
  MessageGeneratorService,
  type GeneratorMessage,
  type GeneratorMessageItem,
  type GeneratorStation,
  type GeneratorTemplating,
} from "../generator/service.js";
import {
  generateMessage,
  getSendTimeout,
  getShouldSend,
} from "../templating/templating.js";
import { Logger } from "@nestjs/common";

/**
 * Renders a stored message with the ported generator.
 *
 * Shared by the preview route and the delivery job so the two cannot drift:
 * both build the same `GeneratorMessage` from the same repositories and run the
 * same Collect/Resolve flow. A second renderer is exactly what #227 forbids.
 */
@Injectable()
export class MessageRenderService {
  private readonly templating: GeneratorTemplating = {
    generateMessage: (template, data, macros) =>
      generateMessage(template, data, macros, this.logger),
    getSendTimeout: (template, data, macros) =>
      getSendTimeout(template, data, macros, this.logger),
    getShouldSend: (template, data, macros) =>
      getShouldSend(template, data, macros, this.logger),
  };

  private readonly logger = new Logger(MessageRenderService.name);

  constructor(
    private readonly messages: MessagesRepository,
    private readonly stationsData: StationsDataRepository,
    private readonly dashboard: DashboardRepository,
    private readonly settings: SettingsRepository,
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
  ) {}

  /**
   * Builds the resolver context the generator's requests resolve against.
   *
   * The Deye report interval and the assumed-offline count come from the
   * Processor's own validated configuration, which is the same shared `.env`
   * the Python service reads.
   */
  private resolverContext(): RequestResolverContext {
    const stationsData: RequestResolverContext["stationsData"] = {
      getAverageColumn: (stationId, column, start, end) =>
        this.stationsData.getAverageColumn(
          stationId,
          column as Parameters<StationsDataRepository["getAverageColumn"]>[1],
          start,
          end,
        ),
      getLastStationData: async (stationId) => {
        const record = await this.stationsData.getLastStationData(stationId);
        return record === null ? null : { batterySoc: record.batterySoc };
      },
      getAssumedConnectionStatus: (stationId, interval, reports) =>
        this.stationsData.getAssumedConnectionStatus(
          stationId,
          interval,
          reports,
        ),
    };

    const stations: RequestResolverContext["stations"] = {
      getStation: (stationId) => this.dashboard.getStationById(stationId),
    };

    const extData: RequestResolverContext["extData"] = {
      getLastExtDataByUserIds: async (userIds) => {
        const byUser = await this.stationsData.getLastExtDataByUserIds(userIds);
        return new Map(
          [...byUser].map(([id, record]) => [
            id,
            { gridState: record.gridState },
          ]),
        );
      },
    };

    const buildings: RequestResolverContext["buildings"] = {
      getBuildingByStationId: (stationId) =>
        this.dashboard.getBuildingByStationId(stationId),
    };

    const settings: RequestResolverContext["settings"] = {
      getInt: (key, fallback) => this.settings.getInt(key, fallback),
      getNumber: (key, fallback) => this.settings.getNumber(key, fallback),
    };

    return {
      reportIntervalSeconds: this.config.deyeReportIntervalSeconds,
      assumedOfflineReports: this.config.deyeAssumedOfflineReports,
      stationsData,
      stations,
      extData,
      buildings,
      settings,
    };
  }

  /**
   * Loads the stations a message renders.
   *
   * The Python service loaded *all* server stations and filtered by id, so an
   * unknown id is silently dropped rather than rejected; this keeps that.
   */
  private async loadStations(ids: string[]): Promise<GeneratorStation[]> {
    const requested = new Set(ids);
    const records = await this.dashboard.getStationsByIds(ids);
    return [...records.values()]
      .filter((record) => requested.has(record.id))
      .map((record) => ({
        id: record.id,
        stationId: record.stationId,
        stationName: record.stationName,
        stationAlias: record.stationAlias,
        gridInterconnectionType: record.gridInterconnectionType,
        connectionStatus: record.connectionStatus,
        batteryCapacity: record.batteryCapacity,
        enabled: record.enabled,
        order: record.order,
      }));
  }

  /** Builds a generator bound to the Processor's timezone and repositories. */
  private generator(): MessageGeneratorService {
    return new MessageGeneratorService(
      this.templating,
      {
        getStationDataTuple: (stationId, timeZone) =>
          this.stationsData.getStationDataTuple(stationId, timeZone),
        resolve: this.resolverContext(),
      },
      this.config.botTimezone,
    );
  }

  /** Loads the stations named by the given document ids. */
  stationsFor(ids: string[]): Promise<GeneratorStation[]> {
    return this.loadStations(ids);
  }

  /** Reads `last_sent_time` for an existing message, if the id is given. */
  async lastSentTime(id: string | undefined): Promise<Date | null> {
    if (id === undefined) return null;
    const existing = await this.messages.getMessage(id);
    return existing?.lastSentTime ?? null;
  }

  /**
   * Renders an arbitrary candidate (a draft or a preview request).
   *
   * `force` and `include_data` mirror the legacy preview route, which always
   * asked for the data so the admin UI could show it.
   */
  async render(
    message: GeneratorMessage,
    force: boolean,
    includeData: boolean,
  ): Promise<GeneratorMessageItem> {
    const generator = this.generator();
    const item = await generator.generateMessage(message, force, includeData);
    if (item === null) {
      // The legacy route raised with the captured generator output; there is
      // no output to capture here, so the reason is stated instead.
      throw new Error(`Cannot render message '${message.name ?? "-"}`);
    }
    return item;
  }

  /**
   * Renders a stored message for delivery.
   *
   * Returns `null` when there is nothing to send — every station disabled, the
   * same condition the Python `periodic_send` skipped on. `force` is false
   * because a disabled station must not be delivered.
   */
  async renderStored(
    message: MessageRecord,
  ): Promise<GeneratorMessageItem | null> {
    const stations = await this.loadStations(message.stationIds);
    const candidate: GeneratorMessage = {
      name: message.name,
      messageTemplate: message.messageTemplate ?? "",
      shouldSendTemplate: message.shouldSendTemplate,
      timeoutTemplate: message.timeoutTemplate ?? "",
      templateMacros: message.templateMacros,
      stations,
      lastSentTime: message.lastSentTime,
      language: message.language,
    };
    const generator = this.generator();
    return generator.generateMessage(candidate, false, false);
  }
}
