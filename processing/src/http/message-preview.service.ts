import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../config/processing.config.js";
import { DashboardRepository } from "../database/repositories/dashboard.repository.js";
import { MessagesRepository } from "../database/repositories/messages.repository.js";
import { StationsDataRepository } from "../database/repositories/stations-data.repository.js";
import { SettingsRepository } from "../database/repositories/settings.repository.js";
import type { RequestResolverContext } from "../messages/generator/context.js";
import {
  MessageGeneratorService,
  type GeneratorMessage,
  type GeneratorStation,
  type GeneratorTemplating,
} from "../messages/generator/service.js";
import {
  generateMessage,
  getSendTimeout,
  getShouldSend,
} from "../messages/templating/templating.js";
import type { MessagePreviewRequestDto } from "./message-preview.dto.js";

/**
 * Serves the admin message preview.
 *
 * Replaces `POST /api/messages/getPreview`
 * (`back-end/app/routes/messages.py`) with the same request/response shape. The
 * legacy route was request-driven, so this is a straight port: nothing is
 * queued, sent or persisted, and `id` is read only to recover `last_sent_time`.
 */
@Injectable()
export class MessagePreviewService {
  private readonly logger = new Logger(MessagePreviewService.name);

  private readonly templating: GeneratorTemplating = {
    generateMessage: (template, data, macros) =>
      generateMessage(template, data, macros, this.logger),
    getSendTimeout: (template, data, macros) =>
      getSendTimeout(template, data, macros, this.logger),
    getShouldSend: (template, data, macros) =>
      getShouldSend(template, data, macros, this.logger),
  };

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
    return {
      reportIntervalSeconds: this.config.deyeReportIntervalSeconds,
      assumedOfflineReports: this.config.deyeAssumedOfflineReports,
      stationsData: {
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
      },
      stations: {
        getStation: (stationId) => this.dashboard.getStationById(stationId),
      },
      extData: {
        getLastExtDataByUserIds: async (userIds) => {
          const byUser =
            await this.stationsData.getLastExtDataByUserIds(userIds);
          return new Map(
            [...byUser].map(([id, record]) => [
              id,
              { gridState: record.gridState },
            ]),
          );
        },
      },
      buildings: {
        getBuildingByStationId: (stationId) =>
          this.dashboard.getBuildingByStationId(stationId),
      },
      settings: {
        getInt: (key, fallback) => this.settings.getInt(key, fallback),
        getNumber: (key, fallback) => this.settings.getNumber(key, fallback),
      },
    };
  }

  /**
   * Loads the stations the request names.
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

  /** Reads `last_sent_time` for an existing message, if the id is given. */
  private async lastSentTime(id: string | undefined): Promise<Date | null> {
    if (id === undefined) return null;
    const existing = await this.messages.getMessage(id);
    return existing?.lastSentTime ?? null;
  }

  async preview(request: MessagePreviewRequestDto): Promise<{
    success: boolean;
    message: string;
    shouldSend: boolean;
    timeout: number;
    nextSendTime: string;
    data: Record<string, unknown> | null;
  }> {
    const [stations, lastSentTime] = await Promise.all([
      this.loadStations(request.stations),
      this.lastSentTime(request.id),
    ]);

    const message: GeneratorMessage = {
      name: request.name,
      messageTemplate: request.messageTemplate,
      shouldSendTemplate: request.shouldSendTemplate ?? null,
      timeoutTemplate: request.timeoutTemplate,
      templateMacros: request.templateMacros ?? null,
      stations,
      lastSentTime,
      language: request.language,
    };

    const generator = new MessageGeneratorService(
      this.templating,
      {
        getStationDataTuple: (stationId, timeZone) =>
          this.stationsData.getStationDataTuple(stationId, timeZone),
        resolve: this.resolverContext(),
      },
      this.config.botTimezone,
    );

    // `force` and `include_data` mirror the legacy route, which always asked
    // for the data so the admin UI could show it.
    const item = await generator.generateMessage(message, true, true);
    if (item === null) {
      // The legacy route raised with the captured generator output; there is
      // no output to capture here, so the reason is stated instead.
      throw new Error(`Cannot render message '${request.name}'`);
    }

    return {
      success: true,
      message: item.message,
      shouldSend: item.shouldSend,
      timeout: item.timeout,
      nextSendTime: item.nextSendTime.toISOString(),
      data: item.data,
    };
  }
}
