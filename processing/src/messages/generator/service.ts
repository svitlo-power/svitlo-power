import {
  TemplateMethodMode,
  TemplateRequestContext,
  bindRequest,
  type RequestResolverContext,
  type TemplateRequest,
} from "./context.js";
import { REQUEST_PARAM_NAMES, createRequest } from "./requests.js";
import { formatInTimeZone, toIsoInTimeZone } from "../../utils/messageTime.js";

/**
 * Port of `back-end/app/services/message_generator/service.py`.
 *
 * The Collect/Resolve two-pass flow is preserved exactly:
 *
 * 1. Render in **Collect** mode, which records the requests a template makes
 *    and returns the request objects themselves.
 * 2. Resolve the collected requests on the host.
 * 3. Re-bind in **Resolve** mode and render again, so the template sees values.
 *
 * The control context (should-send and timeout) and the content context (message
 * body) are separate, mirroring the Python code: a request made only by the body
 * is not resolved for the control pass.
 */

/** A station as the template sees it. */
export interface StationTemplateData {
  [key: string]: unknown;
  name: string | null;
  grid_interconnection_type: string | null;
  connection_status: string | null;
  battery_capacity: number | null;
}

/** Template data handed to the sandbox. */
export interface GeneratorTemplateData {
  stations: StationTemplateData[];
  station?: StationTemplateData;
  now: string;
  last_sent_time: string | null;
  timeout?: number;
  [key: string]: unknown;
}

/** A station the generator was asked to render. */
export interface GeneratorStation {
  /** Station document id. */
  id: string;
  /** External Deye station id, used to look up station data. */
  stationId: number | null;
  stationName: string | null;
  stationAlias: Record<string, string> | null;
  gridInterconnectionType: string | null;
  connectionStatus: string | null;
  batteryCapacity: number | null;
  enabled: boolean;
  order: number;
}

/** A message to render. */
export interface GeneratorMessage {
  name: string | null;
  messageTemplate: string;
  shouldSendTemplate: string | null;
  timeoutTemplate: string;
  templateMacros: string | null;
  stations: GeneratorStation[];
  lastSentTime: Date | null;
  language: string | null;
}

/** Result of a render, mirroring the Python `MessageItem`. */
export interface GeneratorMessageItem {
  message: string;
  shouldSend: boolean;
  timeout: number;
  nextSendTime: Date;
  data: Record<string, unknown> | null;
}

/** Host data access the generator needs, beyond the request resolvers. */
export interface GeneratorDependencies {
  /**
   * Loads the previous/current measurement pair for a station, with each
   * `last_update_time` rendered in `timeZone` (the message timezone).
   */
  getStationDataTuple(
    stationId: number,
    timeZone: string,
  ): Promise<Record<string, unknown> | null>;
  /** Resolves the requests collected during a pass. */
  resolve: RequestResolverContext;
}

/** Render functions the templating layer provides. */
export interface GeneratorTemplating {
  generateMessage(
    template: string,
    data: GeneratorTemplateData,
    macros: string | null,
  ): Promise<string>;
  getSendTimeout(
    template: string,
    data: GeneratorTemplateData,
    macros: string | null,
  ): Promise<number>;
  getShouldSend(
    template: string | null,
    data: GeneratorTemplateData,
    macros: string | null,
  ): Promise<boolean>;
}

/**
 * Request method names bound onto every station entry, mirroring `_add_methods`.
 */
const STATION_METHODS = Object.keys(REQUEST_PARAM_NAMES);

/**
 * Renders a message.
 *
 * Returns `null` when there is nothing to send, exactly as the Python service
 * did when every station was disabled: the delivery job treats `null` as "skip
 * this tick" rather than as a failure.
 */
export class MessageGeneratorService {
  constructor(
    private readonly templating: GeneratorTemplating,
    private readonly dependencies: GeneratorDependencies,
    private readonly timezone: string,
  ) {}

  /**
   * Builds the template data for a message.
   *
   * Stations are sorted by `order` and disabled ones are skipped unless the
   * caller forces them, matching the Python `sorted(message.stations, key=…)`
   * plus the `enabled` check.
   */
  private async populateStationsData(
    message: GeneratorMessage,
    force: boolean,
  ): Promise<{
    data: GeneratorTemplateData;
    station: GeneratorStation | null;
  }> {
    const stations = [...message.stations].sort((a, b) => a.order - b.order);
    const data: GeneratorTemplateData = {
      stations: [],
      // `now` and `last_sent_time` are rendered in the message timezone, as
      // the Python generator did with `datetime.now(self._message_timezone)`
      // and `last_sent_time.astimezone(self._message_timezone)`. Emitting UTC
      // here would make a migrated template format the wrong local time.
      now: toIsoInTimeZone(new Date(), this.timezone),
      last_sent_time: formatInTimeZone(message.lastSentTime, this.timezone),
    };

    let messageStation: GeneratorStation | null = null;

    for (const station of stations) {
      if (!station.enabled && !force) continue;

      const measured =
        (await this.dependencies.getStationDataTuple(
          station.stationId ?? 0,
          this.timezone,
        )) ?? {};
      const stationName =
        station.stationAlias && message.language
          ? (station.stationAlias[message.language] ?? station.stationName)
          : station.stationName;

      const entry: StationTemplateData = {
        ...measured,
        // `get_estimate_discharge_time` and `get_ext_grid_state` take the
        // station *document* id, which `_add_methods` reads off `entry.id`.
        // The Python `to_dict()` supplied it; without it the request was
        // bound to `""` and the estimate silently returned "00:00".
        id: station.id,
        name: stationName,
        grid_interconnection_type: station.gridInterconnectionType,
        connection_status: station.connectionStatus,
        battery_capacity: station.batteryCapacity,
      };
      data.stations.push(entry);

      // A single-station message also exposes `station` at the top level.
      if (stations.length === 1) {
        data.station = entry;
        messageStation = station;
      }
    }

    return { data, station: messageStation };
  }

  /**
   * Binds the six request methods onto every station entry that has data.
   *
   * Mirrors `_add_methods`, including the `current.station_id` guard: a station
   * with no measurement has no `current` and therefore no methods.
   */
  private addMethods(
    data: GeneratorTemplateData,
    lastSentTime: Date | null,
    mode: TemplateMethodMode,
    context: TemplateRequestContext,
  ): void {
    const targets: StationTemplateData[] = [...data.stations];
    if (data.station) targets.push(data.station);

    for (const entry of targets) {
      const current = entry.current as
        { station_id?: number | null } | undefined;
      if (!current) continue;

      // The Deye station id is what the numeric requests average over; the
      // estimate-discharge request is the documented exception that takes the
      // station *document* id instead.
      const stationId = current.station_id;
      if (stationId === null || stationId === undefined) continue;

      const documentId = (entry.id as string | undefined) ?? "";
      const fixed: Record<string, Record<string, unknown>> = {
        get_average: { station_id: stationId, start_date: lastSentTime },
        get_average_all: { station_id: stationId },
        get_average_minutes: { station_id: stationId },
        get_assumed_state: { station_id: stationId },
        get_estimate_discharge_time: { station_id: documentId },
        get_ext_grid_state: { station_id: documentId },
      };

      for (const name of STATION_METHODS) {
        entry[name] = bindRequest(
          name,
          REQUEST_PARAM_NAMES[name],
          fixed[name],
          context,
          mode,
          createRequest,
        );
      }
    }
  }

  /**
   * Renders the control templates and returns timeout/should-send.
   *
   * The collected requests are resolved through the shared context so the
   * caller can report them alongside the content requests.
   */
  private async renderControl(
    message: GeneratorMessage,
    data: GeneratorTemplateData,
    includeData: boolean,
  ): Promise<{
    timeout: number;
    shouldSend: boolean;
    context: TemplateRequestContext;
  }> {
    const control = new TemplateRequestContext(includeData);
    this.addMethods(
      data,
      message.lastSentTime,
      TemplateMethodMode.Collect,
      control,
    );

    // Both control templates are rendered once in Collect mode so their
    // requests are known before the single resolve below.
    await this.templating.getSendTimeout(
      message.timeoutTemplate,
      data,
      message.templateMacros,
    );
    await this.templating.getShouldSend(
      message.shouldSendTemplate,
      data,
      message.templateMacros,
    );

    await control.resolveRequests(this.dependencies.resolve);
    this.addMethods(
      data,
      message.lastSentTime,
      TemplateMethodMode.Resolve,
      control,
    );

    const timeout = await this.templating.getSendTimeout(
      message.timeoutTemplate,
      data,
      message.templateMacros,
    );
    const shouldSend = await this.templating.getShouldSend(
      message.shouldSendTemplate,
      data,
      message.templateMacros,
    );

    // The body sees the resolved timeout, as the Python code set it before
    // rendering the content.
    data.timeout = timeout;
    return { timeout, shouldSend, context: control };
  }

  /** Renders the message body and returns its content plus collected data. */
  private async renderContent(
    message: GeneratorMessage,
    data: GeneratorTemplateData,
    includeData: boolean,
  ): Promise<{ content: string; context: TemplateRequestContext }> {
    const content = new TemplateRequestContext(includeData);
    this.addMethods(
      data,
      message.lastSentTime,
      TemplateMethodMode.Collect,
      content,
    );

    await this.templating.generateMessage(
      message.messageTemplate,
      data,
      message.templateMacros,
    );
    await content.resolveRequests(this.dependencies.resolve);
    this.addMethods(
      data,
      message.lastSentTime,
      TemplateMethodMode.Resolve,
      content,
    );

    const rendered = await this.templating.generateMessage(
      message.messageTemplate,
      data,
      message.templateMacros,
    );
    return { content: rendered, context: content };
  }

  async generateMessage(
    message: GeneratorMessage,
    force = false,
    includeData = false,
  ): Promise<GeneratorMessageItem | null> {
    const hasEnabled = message.stations.some((station) => station.enabled);
    if (!hasEnabled && !force) return null;

    const { data, station } = await this.populateStationsData(message, force);
    if (message.stations.length === 1 && station === null) return null;

    const {
      timeout,
      shouldSend,
      context: controlContext,
    } = await this.renderControl(message, data, includeData);
    const { content, context: contentContext } = await this.renderContent(
      message,
      data,
      includeData,
    );

    const nextSendTime = new Date(
      (message.lastSentTime?.getTime() ?? 0) + timeout * 1000,
    );
    const now = Date.now();

    // The Python code concatenated the two collected lists; the control
    // requests come first, matching that order.
    const requests = [
      ...controlContext.collectedData,
      ...contentContext.collectedData,
    ];

    return {
      message: content,
      shouldSend,
      timeout,
      // A next-send time in the past is reported as now, so the delivery job
      // sends on this tick rather than waiting for a time that already passed.
      nextSendTime: nextSendTime.getTime() < now ? new Date(now) : nextSendTime,
      data: includeData
        ? {
            ...data,
            requests,
          }
        : null,
    };
  }
}

/** Re-exported so callers can type a bound method without importing context. */
export type { TemplateRequest };
