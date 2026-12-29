import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import {
  buildDashboardConfig,
  DASHBOARD_SETTING_KEYS,
  DEFAULT_DASHBOARD_TITLE,
  SecretCipher,
} from "@svitlo-power/shared-typescript";
import { processingConfig } from "../config/processing.config.js";
import { AuditLogRepository } from "../database/repositories/audit-log.repository.js";
import { BotsRepository } from "../database/repositories/bots.repository.js";
import { ChatsRepository } from "../database/repositories/chats.repository.js";
import { DashboardRepository } from "../database/repositories/dashboard.repository.js";
import { ExtDataRepository } from "../database/repositories/ext-data.repository.js";
import { MessagesRepository } from "../database/repositories/messages.repository.js";
import { PushDevicesRepository } from "../database/repositories/push-devices.repository.js";
import { PushTopicsRepository } from "../database/repositories/push-topics.repository.js";
import { SettingsRepository } from "../database/repositories/settings.repository.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import { StationsRepository } from "../database/repositories/stations.repository.js";
import { UsersRepository } from "../database/repositories/users.repository.js";
import { toLinkRef } from "../database/repositories/repository.utils.js";
import { TelegramWebhookService } from "../messages/delivery/telegram-webhook.service.js";
import type {
  CreateAllowedChatRequestDto,
  CreateBotRequestDto,
  CreateMessageRequestDto,
  CreateStationConnectionRequestDto,
  CreateUserRequestDto,
  ExtDataCreateRequestDto,
  SaveBuildingRequestDto,
  SaveDashboardConfigRequestDto,
  SaveStationRequestDto,
  UpdateBotRequestDto,
  UpdateMessageRequestDto,
  UpdateStationConnectionRequestDto,
  UpdateUserRequestDto,
} from "./admin-mutation.dto.js";
import {
  createChanges,
  deleteChanges,
  diffChanges,
  type FieldChange,
} from "./audit-changes.js";
import type { AuditContext } from "./audit-context.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { IdentityService } from "../identity/identity.service.js";
import { RefreshCoordinator } from "../triggers/refresh-coordinator.service.js";
import { MessagePreviewService } from "./message-preview.service.js";
import {
  createReporterJwt,
  generateApiToken,
  generatePasswordResetToken,
} from "./reporter-token.js";

interface UserLookupResult {
  id: string;
  name: string;
  isActive: boolean;
  isReporter: boolean;
  isAdmin: boolean;
  hasApiKey: boolean;
  apiKey: string | null;
  reportMode: "ping" | "event" | null;
}

/**
 * Admin mutations for Phase 6.2b (#218).
 *
 * Each method applies the domain write through its Phase 6.0 repository,
 * appends the audit row(s) via {@link run}, and returns the legacy-shaped
 * result. SSE broadcasts stay in the back-end (the proxy owns them, so a
 * flag flip back to the legacy path keeps them identical); the snapshot
 * rebuild moved in-process in Phase 6.2c (#225): mutations that feed the
 * snapshot request one through {@link RefreshCoordinator} directly, exactly
 * as the legacy back-end called `refresh_and_publish()` inline.
 *
 * Error policy is the clean one agreed for this phase: unknown ids answer
 * 404, read-only settings 409, duplicate user names 409 — instead of the
 * legacy silent successes. The back-end proxy passes status and detail
 * through unchanged.
 */
@Injectable()
export class AdminMutationService {
  private readonly logger = new Logger(AdminMutationService.name);

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly auditLog: AuditLogRepository,
    private readonly dashboard: DashboardRepository,
    private readonly stations: StationsRepository,
    private readonly settings: SettingsRepository,
    private readonly bots: BotsRepository,
    private readonly users: UsersRepository,
    private readonly chats: ChatsRepository,
    private readonly messages: MessagesRepository,
    private readonly pushTopics: PushTopicsRepository,
    private readonly pushDevices: PushDevicesRepository,
    private readonly extData: ExtDataRepository,
    private readonly stationConnections: StationConnectionsRepository,
    private readonly webhook: TelegramWebhookService,
    private readonly preview: MessagePreviewService,
    // Optional so unit tests that construct the service positionally keep
    // working; production wiring always provides both.
    @Optional() private readonly refresh?: RefreshCoordinator,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly identity?: IdentityService,
  ) {}

  // -- audit plumbing ---------------------------------------------------------

  /**
   * Applies `mutate`, then appends one audit row per id in `resourceIds`.
   *
   * Ordering is deliberate: the mutation is applied first, then the audit
   * row is written, then the result is returned. A failed audit write
   * therefore fails the request even though the write landed — the caller
   * must never acknowledge an unaudited mutation. The failure is reported
   * as a dedicated 503 (`audit_failed: true`) so the proxy/UI can tell
   * "saved but not audited — do not retry blindly" apart from "nothing
   * happened": retrying a POST create would duplicate the document.
   * Retrying is safe for the idempotent verbs (PUT/PATCH/DELETE); a
   * retried POST may create a second document, which is why the back-end
   * client never retries writes.
   *
   * `changesFor` supplies the field-level diff per id (see
   * `audit-changes.ts`); it defaults to an empty diff for mutations whose
   * before/after snapshots are not captured.
   */
  async run<T>(
    context: AuditContext,
    action: string,
    resource: string,
    mutate: () => Promise<T>,
    resourceIds: string[] | ((result: T) => string[]),
    changesFor?: (resourceId: string, result: T) => FieldChange[],
  ): Promise<T> {
    const result = await mutate();
    const ids =
      typeof resourceIds === "function"
        ? (resourceIds as (result: T) => string[])(result)
        : resourceIds;
    const timestamp = new Date();
    for (const resourceId of ids) {
      try {
        await this.auditLog.append({
          actorSub: context.actorSub,
          action,
          resource,
          resourceId,
          timestamp,
          requestId: context.requestId,
          changes: changesFor ? changesFor(resourceId, result) : [],
        });
      } catch (error) {
        this.logger.error(
          `Audit write failed for ${action} ${resource}/${resourceId} ` +
            `(actor=${context.actorSub || "-"}): ${(error as Error).message}`,
        );
        throw new ServiceUnavailableException({
          message:
            "Mutation saved but the audit write failed; do not retry " +
            "blindly — verify the document and audit_log first",
          audit_failed: true,
          error: "Service Unavailable",
          statusCode: 503,
        });
      }
    }
    return result;
  }

  /**
   * Rebuilds the dashboard snapshot after a mutation that feeds it.
   *
   * Fire-and-forget by design, mirroring the in-process jobs: the write has
   * already landed and been audited, so a failed rebuild must not fail the
   * request — the reconciliation cron still converges the snapshot. The
   * outcome is recorded like the jobs do: `no-lease` (a standby) is not an
   * error, any other unpublished result is.
   */
  private async refreshDashboard(reason: string): Promise<void> {
    if (!this.refresh) return;
    this.metrics?.refreshNotification(reason);
    try {
      const result = await this.refresh.request(
        reason,
        "processing-admin-mutation",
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
        `Admin mutation dashboard refresh (${reason}) failed: ${(error as Error).message}`,
      );
    }
  }

  private notFound(resource: string, id: string): NotFoundException {
    return new NotFoundException({
      message: `${resource} ${id} not found`,
      error: "Not Found",
      statusCode: 404,
    });
  }

  private identityApi(): IdentityService {
    if (!this.identity) {
      throw new ServiceUnavailableException("Identity client is not available");
    }
    return this.identity;
  }

  private getUserById(id: string): Promise<UserLookupResult | null> {
    if (this.config.usersViaIdentity) {
      return this.identityApi()
        .get<Omit<UserLookupResult, "apiKey"> | null>(
          `/internal/v1/users/${encodeURIComponent(id)}`,
        )
        .then((user) => (user === null ? null : { ...user, apiKey: null }));
    }
    return this.users.getUserById(id);
  }

  // -- Buildings --------------------------------------------------------------

  async createBuilding(context: AuditContext, body: SaveBuildingRequestDto) {
    const { data, auditData } = await this.buildingData(body);
    const created = await this.run(
      context,
      "create",
      "building",
      () => this.dashboard.createBuilding(data),
      (building) => [building.id],
      () => createChanges(auditData as unknown as Record<string, unknown>),
    );
    void this.refreshDashboard("buildings-change");
    return { success: true, id: created.id };
  }

  async updateBuilding(
    context: AuditContext,
    id: string,
    body: SaveBuildingRequestDto,
  ) {
    const existing = await this.dashboard.getBuildingById(id);
    if (existing === null) throw this.notFound("Building", id);
    const { data, auditData } = await this.buildingData(body);
    const before = buildingSnapshot(existing);
    await this.run(
      context,
      "update",
      "building",
      () => this.dashboard.editBuilding(id, data),
      [id],
      () =>
        diffChanges(before, auditData as unknown as Record<string, unknown>),
    );
    void this.refreshDashboard("buildings-change");
    return { success: true, id };
  }

  /**
   * Resolves a building payload the way the legacy service does: the
   * station link becomes null when it does not resolve, report users are
   * the existing active users. Intentional divergence: missing/inactive
   * report-user ids are dropped here, where legacy stored the `None`
   * results verbatim and crashed the insert (500 in Beanie's encoder);
   * an empty list likewise stores `[]` instead of legacy's `None`, which
   * then failed Pydantic validation on the next Python read. Links are
   * stored as DBRefs so Beanie rollback reads resolve them; the audit
   * copy keeps the wire shape (hex ids).
   */
  private async buildingData(body: SaveBuildingRequestDto) {
    const station =
      body.stationId !== null && body.stationId !== undefined
        ? await this.stations.getStation(body.stationId)
        : null;
    const reportUserIds: string[] = [];
    for (const userId of body.reportUserIds ?? []) {
      if ((await this.getUserById(userId)) !== null) {
        reportUserIds.push(userId);
      }
    }
    const data = {
      name: body.name ?? {},
      color: body.color ?? "#FFFFFF",
      enabled: body.enabled,
      order: body.order,
      station: station === null ? null : toLinkRef("stations", station.id),
      report_users: reportUserIds.map((userId) => toLinkRef("users", userId)),
    };
    const auditData = {
      ...data,
      station: station === null ? null : station.id,
      report_users: reportUserIds,
    };
    return { data, auditData };
  }

  async deleteBuilding(context: AuditContext, id: string) {
    const existing = await this.dashboard.getBuildingById(id);
    if (existing === null) throw this.notFound("Building", id);
    const before = buildingSnapshot(existing);
    await this.run(
      context,
      "delete",
      "building",
      async () => {
        await this.dashboard.deleteBuilding(id);
        const remaining = await this.dashboard.getBuildings(undefined, true);
        await this.dashboard.reorderBuildings(remaining);
      },
      [id],
      () => deleteChanges(before),
    );
    void this.refreshDashboard("buildings-change");
    return { success: true, id };
  }

  // -- Stations ---------------------------------------------------------------

  async updateStation(
    context: AuditContext,
    id: string,
    body: SaveStationRequestDto,
  ) {
    const before = await this.stations.getStationForWrite(id);
    if (before === null) throw this.notFound("Station", id);
    // Normalize here, before both the write and the audit diff, so the
    // recorded `next` values are the ones actually stored.
    const [dischargeTargetSoc, chargeTargetSoc] = await Promise.all([
      this.normalizeSocOverride(
        "discharge_target_soc",
        body.dischargeTargetSoc ?? null,
      ),
      this.normalizeSocOverride(
        "charge_target_soc",
        body.chargeTargetSoc ?? null,
      ),
    ]);
    const data = {
      enabled: body.enabled,
      order: body.order,
      batteryCapacity: body.batteryCapacity ?? null,
      stationAlias: body.alias ?? null,
      dischargeTargetSoc,
      chargeTargetSoc,
    };
    await this.run(
      context,
      "update",
      "station",
      () => this.stations.editStation(id, data),
      [id],
      () =>
        diffChanges(
          stationSnapshot(before),
          data as unknown as Record<string, unknown>,
        ),
    );
    void this.refreshDashboard("station-change");
    return { success: true, id };
  }

  /** Mirrors `StationsRepository._normalize_soc_override`. */
  private async normalizeSocOverride(
    field: "discharge_target_soc" | "charge_target_soc",
    value: number | null,
  ): Promise<number | null> {
    if (value === null) return null;
    const settingValue = await this.settings.getInt(field, 0);
    return value === settingValue ? null : value;
  }

  // -- Settings ---------------------------------------------------------------

  async updateSetting(context: AuditContext, key: string, value: unknown) {
    const setting = await this.settings.getSetting(key);
    if (setting === null) {
      throw new NotFoundException({
        message: `Setting '${key}' not found`,
        error: "Not Found",
        statusCode: 404,
      });
    }
    if (!setting.editable) {
      throw new ConflictException({
        message: `Setting '${key}' is read-only`,
        error: "Conflict",
        statusCode: 409,
      });
    }
    const before = settingSnapshot(setting);
    const updated = await this.run(
      context,
      "update",
      "setting",
      () => this.settings.setValue(key, value),
      [key],
      () => diffChanges(before, { value }),
    );
    void this.refreshDashboard("settings-change");
    return toSettingResponse(updated);
  }

  async bulkUpdateSettings(
    context: AuditContext,
    updates: Record<string, unknown>,
  ) {
    // Read-only rejection happens before any write, as the legacy route does.
    for (const key of Object.keys(updates)) {
      const setting = await this.settings.getSetting(key);
      if (setting !== null && !setting.editable) {
        throw new ConflictException({
          message: `Setting '${key}' is read-only`,
          error: "Conflict",
          statusCode: 409,
        });
      }
    }
    const results: Record<string, boolean> = {};
    // Write then audit per key, inside the loop: a mid-loop failure leaves
    // earlier keys both written and audited (never written-but-unaudited),
    // and the request still fails. Unknown keys report false in the result
    // map and audit nothing, exactly as they write nothing.
    for (const [key, value] of Object.entries(updates)) {
      const current = await this.settings.getSetting(key);
      const updated = await this.settings.setValue(key, value);
      results[key] = updated !== null;
      if (updated !== null) {
        const before =
          current === null ? { value: null } : settingSnapshot(current);
        await this.run(
          context,
          "update",
          "setting",
          async () => undefined,
          [key],
          () => diffChanges(before, { value }),
        );
      }
    }
    if (Object.values(results).some(Boolean)) {
      void this.refreshDashboard("settings-change");
    }
    return results;
  }

  // -- Dashboard config ---------------------------------------------------------

  async updateDashboardConfig(
    context: AuditContext,
    body: SaveDashboardConfigRequestDto,
  ) {
    const schedule = body.outagesSchedule ?? null;
    const updates: Record<string, unknown> = {
      [DASHBOARD_SETTING_KEYS.title]: body.title,
      [DASHBOARD_SETTING_KEYS.outagesScheduleEnabled]: Boolean(
        schedule?.enable,
      ),
    };
    if (schedule?.enable) {
      updates[DASHBOARD_SETTING_KEYS.outagesScheduleRegion] =
        schedule.regionId ?? null;
      updates[DASHBOARD_SETTING_KEYS.outagesScheduleDso] =
        schedule.dsoId ?? null;
      updates[DASHBOARD_SETTING_KEYS.outagesScheduleQueue] =
        schedule.queue ?? null;
    }
    // Pre-validate every backing key before writing any of them: a missing
    // key must fail the request with nothing written and no audit row
    // claiming otherwise (the legacy bulk_update wrote sequentially and
    // raised afterwards; the audit guarantee forbids that here).
    const beforeByKey = new Map<string, Record<string, unknown>>();
    const missing: string[] = [];
    for (const key of Object.keys(updates)) {
      const current = await this.settings.getSetting(key);
      if (current === null) {
        missing.push(key);
      } else {
        beforeByKey.set(key, settingSnapshot(current));
      }
    }
    if (missing.length > 0) {
      throw new HttpException(
        `Unable to save dashboard settings: ${missing.join(", ")}`,
        500,
      );
    }
    for (const [key, value] of Object.entries(updates)) {
      await this.settings.setValue(key, value);
    }
    await this.run(
      context,
      "update",
      "dashboard_config",
      async () => undefined,
      [DASHBOARD_SETTING_KEYS.title],
      () =>
        Object.entries(updates).flatMap(([key, value]) =>
          diffChanges(beforeByKey.get(key) ?? {}, { value }).map((change) => ({
            ...change,
            field: `${key}.${change.field}`,
          })),
        ),
    );
    // Respond from the stored state, exactly like the legacy get_config():
    // schedule ids normalized, enable only when fully configured, and
    // region/dso/queue read back when the schedule was left disabled.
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
    void this.refreshDashboard("config-change");
    return buildDashboardConfig({ title, enabled, region, dso, queue });
  }

  // -- Bots ---------------------------------------------------------------------

  async createBot(context: AuditContext, body: CreateBotRequestDto) {
    const data = {
      token: body.token,
      enabled: body.enabled,
      hook_enabled: body.hookEnabled,
    };
    const created = await this.run(
      context,
      "create",
      "bot",
      () => this.bots.createBot(data),
      (bot) => [bot.id],
      () => createChanges(data as unknown as Record<string, unknown>),
    );
    if (created.enabled) {
      await this.syncBotWebhook(
        "create",
        created.id,
        created.token,
        created.hookEnabled,
      );
    }
    return { success: true, id: created.id };
  }

  async updateBot(
    context: AuditContext,
    id: string,
    body: UpdateBotRequestDto,
  ) {
    const existing = await this.bots.getBot(id);
    if (existing === null) throw this.notFound("Bot", id);
    const data = {
      enabled: body.enabled,
      hook_enabled: body.hookEnabled,
    };
    const updated = await this.run(
      context,
      "update",
      "bot",
      () => this.bots.updateBot(id, data),
      [id],
      () =>
        diffChanges(
          {
            enabled: existing.enabled,
            hook_enabled: existing.hookEnabled,
          },
          data as unknown as Record<string, unknown>,
        ),
    );
    if (updated !== null) {
      await this.syncBotWebhook(
        "update",
        updated.id,
        updated.token,
        updated.enabled ? updated.hookEnabled : false,
      );
    }
    return { success: true, id };
  }

  async deleteBot(context: AuditContext, id: string) {
    const existing = await this.bots.getBot(id);
    if (existing === null) throw this.notFound("Bot", id);
    await this.run(
      context,
      "delete",
      "bot",
      () => this.bots.deleteBot(id),
      [id],
      () =>
        deleteChanges({
          token: existing.token,
          enabled: existing.enabled,
          hook_enabled: existing.hookEnabled,
        }),
    );
    await this.syncBotWebhook("delete", id, existing.token, false);
    return { success: true, id };
  }

  /**
   * Syncs the Telegram webhook after the bot mutation + audit row. Legacy
   * swallows sync failures, and so does this — but a failed sync leaves
   * Telegram's state diverged from the DB with no audit trace, so it logs
   * a structured `WEBHOOK_SYNC_FAILED` line the parity check can grep.
   */
  private async syncBotWebhook(
    action: string,
    botId: string,
    token: string | null,
    hookEnabled: boolean,
  ): Promise<void> {
    const synced = await this.webhook.syncWebhook(botId, token, hookEnabled);
    if (!synced) {
      this.logger.error(
        `WEBHOOK_SYNC_FAILED action=${action} bot=${botId} hookEnabled=${hookEnabled}`,
      );
    }
  }

  // -- Users --------------------------------------------------------------------

  async createUser(context: AuditContext, body: CreateUserRequestDto) {
    this.assertReportMode(body);
    // Any-status duplicate check. Intentional divergence from legacy:
    // create_user only refused *active* duplicates (its get_user filters
    // is_active) and silently allowed a second user when an inactive one
    // held the name. The clean error policy answers 409 for any-status
    // duplicates instead of creating a duplicate account.
    if (!this.config.usersViaIdentity) {
      const existing = await this.users.getUserAnyStatus(body.name);
      if (existing !== null) {
        throw new ConflictException({
          message: `User '${body.name}' already exists`,
          error: "Conflict",
          statusCode: 409,
        });
      }
    }
    const reset =
      this.config.usersViaIdentity || body.isReporter
        ? null
        : generatePasswordResetToken();
    const data = {
      name: body.name,
      password: null,
      is_active: body.isActive,
      is_reporter: body.isReporter,
      is_admin: false,
      api_key: null,
      password_reset_token: reset?.token ?? null,
      reset_token_expiration: reset?.expiresAt ?? null,
      report_mode: body.isReporter ? (body.reportMode ?? null) : null,
    };
    if (this.config.usersViaIdentity) {
      const created = await this.run(
        context,
        "create",
        "user",
        () =>
          this.identityApi().post<{ id: string; resetToken: string | null }>(
            "/internal/v1/users",
            {
              name: body.name,
              isActive: body.isActive,
              roles: [body.isReporter ? "reporter" : "admin"],
              reportMode: body.isReporter ? (body.reportMode ?? null) : null,
            },
          ),
        (user) => [user.id],
        () => createChanges(data as unknown as Record<string, unknown>),
      );
      return { id: created.id, resetToken: created.resetToken };
    }

    const created = await this.run(
      context,
      "create",
      "user",
      () => this.users.createUser(data),
      (user) => [user.id],
      () => createChanges(data as unknown as Record<string, unknown>),
    );
    return { id: created.id, resetToken: reset?.token ?? null };
  }

  async updateUser(
    context: AuditContext,
    id: string,
    body: UpdateUserRequestDto,
  ) {
    this.assertReportMode(body);
    const existing = await this.getUserById(id);
    if (existing === null) throw this.notFound("User", id);
    const data: Record<string, unknown> = {
      name: body.name,
      is_active: body.isActive,
      is_reporter: body.isReporter,
      report_mode: body.isReporter ? (body.reportMode ?? null) : null,
    };
    // Mirrors `UsersRepository.update_user`: leaving reporter mode clears the
    // stored API key and any pending password-reset token.
    if (!body.isReporter && existing.hasApiKey) data.api_key = null;
    if (existing.isReporter && !body.isReporter) {
      data.password_reset_token = null;
      data.reset_token_expiration = null;
    }
    await this.run(
      context,
      "update",
      "user",
      () =>
        this.config.usersViaIdentity
          ? this.identityApi().put(
              `/internal/v1/users/${encodeURIComponent(id)}`,
              {
                name: body.name,
                isActive: body.isActive,
                roles: [body.isReporter ? "reporter" : "admin"],
                reportMode: body.isReporter ? (body.reportMode ?? null) : null,
              },
            )
          : this.users.updateUser(id, data),
      [id],
      () => diffChanges(userSnapshot(existing), data),
    );
    return { success: true, id };
  }

  async deleteUser(context: AuditContext, id: string) {
    const existing = await this.getUserById(id);
    if (existing === null) throw this.notFound("User", id);
    await this.run(
      context,
      "delete",
      "user",
      () =>
        this.config.usersViaIdentity
          ? this.identityApi().delete(
              `/internal/v1/users/${encodeURIComponent(id)}`,
            )
          : this.users.deleteUser(id),
      [id],
      () => deleteChanges(userSnapshot(existing)),
    );
    return { success: true, id };
  }

  async createReporterToken(context: AuditContext, id: string) {
    const user = await this.getUserById(id);
    if (user === null) throw this.notFound("User", id);
    const result = await this.run(
      context,
      "create_token",
      "user",
      async () => {
        if (this.config.usersViaIdentity) {
          return this.identityApi().post<{ token: string }>(
            `/internal/v1/users/${encodeURIComponent(id)}/reporter-token`,
            {},
          );
        }
        const token = user.isReporter
          ? createReporterJwt(user.name, this.config.jwtSecretKey)
          : generateApiToken();
        await this.users.updateUser(id, { api_key: token });
        return { token };
      },
      [id],
      (_id, response) =>
        diffChanges({ api_key: user.apiKey }, { api_key: response.token }),
    );
    return { token: result.token };
  }

  async deleteReporterToken(context: AuditContext, id: string) {
    const user = await this.getUserById(id);
    if (user === null) throw this.notFound("User", id);
    await this.run(
      context,
      "delete_token",
      "user",
      () =>
        this.config.usersViaIdentity
          ? this.identityApi().delete(
              `/internal/v1/users/${encodeURIComponent(id)}/reporter-token`,
            )
          : this.users.updateUser(id, { api_key: null }),
      [id],
      () => diffChanges({ api_key: user.apiKey }, { api_key: null }),
    );
    return { success: true, id };
  }

  private assertReportMode(body: CreateUserRequestDto): void {
    if (body.isReporter && !body.reportMode) {
      throw new ConflictException({
        message: "report_mode must be set when is_reporter is True",
        error: "Conflict",
        statusCode: 409,
      });
    }
  }

  // -- Allowed chats and chat requests -------------------------------------------

  async createAllowedChat(
    context: AuditContext,
    body: CreateAllowedChatRequestDto,
  ) {
    // Direct create has no request row bounding duplicates (legacy approve
    // consumed one): without this check, two POSTs create two rows and a
    // later disallow deletes only one, leaving the chat still allowed.
    if (await this.chats.getIsChatAllowed(body.chatId, body.botId)) {
      throw new ConflictException({
        message: `Chat '${body.chatId}' is already allowed for this bot`,
        error: "Conflict",
        statusCode: 409,
      });
    }
    const created = await this.run(
      context,
      "create",
      "allowed_chat",
      () => this.chats.createAllowedChat(body.chatId, body.botId),
      (chat) => [chat.id],
      (_resourceId, chat) =>
        createChanges({
          chat_id: body.chatId,
          bot: body.botId,
          approve_date: chat.approveDate,
        }),
    );
    return { success: true, id: created.id };
  }

  async deleteAllowedChat(context: AuditContext, id: string) {
    const existing = await this.chats.getAllowedChat(id);
    if (existing === null) throw this.notFound("Allowed chat", id);
    await this.run(
      context,
      "disallow",
      "allowed_chat",
      () => this.chats.disallowChat(id),
      [id],
      () =>
        deleteChanges({
          chat_id: existing.chatId,
          bot: existing.botId,
          approve_date: existing.approveDate,
        }),
    );
    return { success: true, id };
  }

  async patchChatRequest(
    context: AuditContext,
    id: string,
    state: "approved" | "rejected",
  ) {
    const existing = await this.chats.getChatRequest(id);
    if (existing === null) throw this.notFound("Chat request", id);
    await this.run(
      context,
      state === "approved" ? "approve" : "reject",
      "chat_request",
      async () =>
        state === "approved"
          ? this.chats.approveChatRequest(id)
          : this.chats.rejectChatRequest(id),
      [id],
      () =>
        deleteChanges({
          chat_id: existing.chatId,
          bot: existing.botId,
          request_date: existing.requestDate,
        }),
    );
    return { success: true, id };
  }

  async deleteChatRequest(context: AuditContext, id: string) {
    const existing = await this.chats.getChatRequest(id);
    if (existing === null) throw this.notFound("Chat request", id);
    await this.run(
      context,
      "reject",
      "chat_request",
      () => this.chats.rejectChatRequest(id),
      [id],
      () =>
        deleteChanges({
          chat_id: existing.chatId,
          bot: existing.botId,
          request_date: existing.requestDate,
        }),
    );
    return { success: true, id };
  }

  // -- Messages -------------------------------------------------------------------

  async createMessage(context: AuditContext, body: CreateMessageRequestDto) {
    const { data, auditData } = await this.messageData(body);
    const created = await this.run(
      context,
      "create",
      "message",
      () => this.messages.create(data),
      (message) => [message.id],
      () => createChanges(auditData as unknown as Record<string, unknown>),
    );
    return { success: true, id: created.id };
  }

  async updateMessage(
    context: AuditContext,
    id: string,
    body: UpdateMessageRequestDto,
  ) {
    const existing = await this.messages.getMessage(id);
    if (existing === null) throw this.notFound("Message", id);
    const { data, auditData } = await this.messageData(body, id);
    await this.run(
      context,
      "update",
      "message",
      () => this.messages.update(id, data),
      [id],
      () =>
        diffChanges(
          messageSnapshot(existing),
          auditData as unknown as Record<string, unknown>,
        ),
    );
    return { success: true, id };
  }

  /**
   * Resolves a message payload the way the legacy repository does. A missing
   * bot stores `bot: null` (legacy `Bot.get` returns None and the insert
   * succeeds; delivery skips bot-less messages). A missing station answers
   * 404 — legacy crashed the insert on a `[None]` link list, so this is the
   * clean-error improvement over a 500. Links are stored as DBRefs so
   * Beanie rollback reads resolve them; the audit copy keeps the wire shape
   * (hex ids).
   */
  private async messageData(
    body: CreateMessageRequestDto,
    existingId?: string,
  ) {
    const botExists = (await this.bots.getBot(body.botId)) !== null;
    for (const stationId of body.stations) {
      if ((await this.stations.getStation(stationId)) === null) {
        throw this.notFound("Station", stationId);
      }
    }
    const migrated = await this.evaluateMigrated(body, existingId);
    const data = {
      channel_id: body.channelId,
      name: body.name,
      message_template: body.messageTemplate,
      should_send_template: body.shouldSendTemplate,
      timeout_template: body.timeoutTemplate,
      template_macros: body.templateMacros ?? null,
      bot: botExists ? toLinkRef("bots", body.botId) : null,
      enabled: body.enabled,
      language: body.language,
      migrated,
      stations: body.stations.map((id) => toLinkRef("stations", id)),
    };
    const auditData = {
      ...data,
      bot: botExists ? body.botId : null,
      stations: [...body.stations],
    };
    return { data, auditData };
  }

  async deleteMessage(context: AuditContext, id: string) {
    const existing = await this.messages.getMessage(id);
    if (existing === null) throw this.notFound("Message", id);
    await this.run(
      context,
      "delete",
      "message",
      () => this.messages.delete(id),
      [id],
      () => deleteChanges(messageSnapshot(existing)),
    );
    return { success: true, id };
  }

  async saveMessageState(context: AuditContext, id: string, enabled: boolean) {
    const existing = await this.messages.getMessage(id);
    if (existing === null) throw this.notFound("Message", id);
    await this.run(
      context,
      "set_state",
      "message",
      () => this.messages.saveState(id, enabled),
      [id],
      () => diffChanges({ enabled: existing.enabled }, { enabled }),
    );
    return { success: true, id };
  }

  /**
   * Whether the candidate content renders error-free under the Processing
   * preview (#224). Any render failure leaves the flag false, exactly as the
   * legacy `_evaluate_migrated` does; the save itself still succeeds. On
   * update the existing id is passed so the preview renders with the real
   * `last_sent_time` (legacy omitted it, so its gate could diverge from
   * production rendering — an intentional accuracy improvement).
   */
  private async evaluateMigrated(
    body: CreateMessageRequestDto,
    existingId?: string,
  ): Promise<boolean> {
    try {
      await this.preview.preview({
        id: existingId,
        name: body.name,
        messageTemplate: body.messageTemplate,
        timeoutTemplate: body.timeoutTemplate,
        shouldSendTemplate: body.shouldSendTemplate,
        templateMacros: body.templateMacros ?? undefined,
        stations: body.stations,
        language: body.language,
      });
      return true;
    } catch (error) {
      this.logger.warn(
        `Message '${body.name}' is not migrated: ${(error as Error).message}`,
      );
      return false;
    }
  }

  // -- Push topics ----------------------------------------------------------------

  async setPushTopicState(
    context: AuditContext,
    key: string,
    enabled: boolean,
  ) {
    const topic = await this.pushTopics.getTopic(key);
    if (topic === null) throw this.notFound("Push topic", key);
    await this.run(
      context,
      "set_state",
      "push_topic",
      () => this.pushTopics.setEnabled(key, enabled),
      [key],
      () => diffChanges({ enabled: topic.enabled }, { enabled }),
    );
    return { success: true, id: key };
  }

  // -- Ext data ---------------------------------------------------------------------

  async createExtData(context: AuditContext, body: ExtDataCreateRequestDto) {
    const user = await this.getUserById(body.userId);
    if (user === null) throw this.notFound("User", body.userId);
    const receivedAt = body.receivedAt ? new Date(body.receivedAt) : new Date();
    if (Number.isNaN(receivedAt.getTime())) {
      throw new ConflictException({
        message: `Invalid receivedAt: ${body.receivedAt}`,
        error: "Conflict",
        statusCode: 409,
      });
    }
    const createdId = await this.run(
      context,
      "create",
      "ext_data",
      () => this.extData.addExtData(body.userId, body.gridState, receivedAt),
      (id) => [id],
      () =>
        createChanges({
          user_id: body.userId,
          grid_state: body.gridState,
          received_at: receivedAt,
        }),
    );
    void this.refreshDashboard("station-change");
    return { id: createdId };
  }

  async deleteExtData(context: AuditContext, id: string) {
    const existing = await this.extData.getExtDataById(id);
    if (existing === null) throw this.notFound("Ext-data record", id);
    await this.run(
      context,
      "delete",
      "ext_data",
      () => this.extData.delete(id),
      [id],
      () =>
        deleteChanges({
          user_id: existing.userId,
          grid_state: existing.gridState,
          received_at: existing.receivedAt,
        }),
    );
    void this.refreshDashboard("station-change");
    return { success: true, id };
  }

  // -- Station connections ----------------------------------------------------------

  async createStationConnection(
    context: AuditContext,
    body: CreateStationConnectionRequestDto,
  ) {
    const cipher = new SecretCipher(this.config.secretKey);
    const data = {
      name: body.name,
      base_url: body.baseUrl,
      app_id: body.appId,
      app_secret: cipher.encrypt(body.appSecret),
      email: body.email,
      password: cipher.encrypt(body.password),
      sync_stations_on_poll: body.syncStationsOnPoll ?? false,
    };
    const created = await this.run(
      context,
      "create",
      "station_connection",
      () => this.stationConnections.addConnection(data),
      (connection) => [connection.id],
      () => createChanges(data as unknown as Record<string, unknown>),
    );
    return { success: true, id: created.id };
  }

  async updateStationConnection(
    context: AuditContext,
    id: string,
    body: UpdateStationConnectionRequestDto,
  ) {
    const existing = await this.stationConnections.getConnection(id);
    if (existing === null) throw this.notFound("Station connection", id);
    const cipher = new SecretCipher(this.config.secretKey);
    const data: Record<string, unknown> = {
      name: body.name,
      base_url: body.baseUrl,
      app_id: body.appId,
      email: body.email,
      sync_stations_on_poll: body.syncStationsOnPoll ?? false,
    };
    // Empty/absent secrets keep the stored ciphertext, as the legacy service.
    // Carrying the existing ciphertext in `data` keeps the audit diff free of
    // phantom secret changes; the `$set` writes the same value back.
    data.app_secret = body.appSecret
      ? cipher.encrypt(body.appSecret)
      : existing.appSecret;
    data.password = body.password
      ? cipher.encrypt(body.password)
      : existing.password;
    await this.run(
      context,
      "update",
      "station_connection",
      () =>
        this.stationConnections.saveConnection({
          _id: id,
          ...(data as Record<string, unknown>),
        } as never),
      [id],
      () =>
        diffChanges(
          {
            name: existing.name,
            base_url: existing.baseUrl,
            app_id: existing.appId,
            app_secret: existing.appSecret,
            email: existing.email,
            password: existing.password,
            sync_stations_on_poll: existing.syncStationsOnPoll,
          },
          data,
        ),
    );
    return { success: true, id };
  }

  async deleteStationConnection(context: AuditContext, id: string) {
    const existing = await this.stationConnections.getConnection(id);
    if (existing === null) throw this.notFound("Station connection", id);
    const stationsCount = await this.stations.countByConnection(id);
    if (stationsCount > 0) {
      throw new ConflictException({
        message: `Connection is used by ${stationsCount} station(s)`,
        error: "Conflict",
        statusCode: 409,
      });
    }
    await this.run(
      context,
      "delete",
      "station_connection",
      () => this.stationConnections.deleteConnection(id),
      [id],
      () =>
        deleteChanges({
          name: existing.name,
          base_url: existing.baseUrl,
          app_id: existing.appId,
          app_secret: existing.appSecret,
          email: existing.email,
          password: existing.password,
          sync_stations_on_poll: existing.syncStationsOnPoll,
        }),
    );
    return { success: true, id };
  }

  // -- Push devices (admin) -----------------------------------------------------------

  async deletePushDevice(context: AuditContext, id: string) {
    const existing = await this.pushDevices.getDeviceById(id);
    if (existing === null) throw this.notFound("Push device", id);
    await this.run(
      context,
      "delete",
      "push_device",
      () => this.pushDevices.deleteDeviceById(id),
      [id],
      () =>
        deleteChanges({
          token: existing.token,
          platform: existing.platform,
          language: existing.language,
          enabled: existing.enabled,
          disabled_topics: existing.disabledTopics,
          buildings: existing.buildingIds,
          app_version: existing.appVersion,
        }),
    );
    return { success: true, id };
  }
}

/** Before-snapshot of a building record, in stored field names. */
function buildingSnapshot(building: {
  name: Record<string, string>;
  color: string;
  enabled: boolean;
  order: number;
  stationId: string | null;
  reportUserIds: string[];
}): Record<string, unknown> {
  return {
    name: building.name,
    color: building.color,
    enabled: building.enabled,
    order: building.order,
    station: building.stationId,
    report_users: building.reportUserIds,
  };
}

/** Before-snapshot of a station admin record, in stored field names. */
function stationSnapshot(station: {
  enabled: boolean;
  order: number;
  batteryCapacity: number | null;
  stationAlias: Record<string, string> | null;
  dischargeTargetSoc: number | null;
  chargeTargetSoc: number | null;
}): Record<string, unknown> {
  return {
    enabled: station.enabled,
    order: station.order,
    batteryCapacity: station.batteryCapacity,
    stationAlias: station.stationAlias,
    dischargeTargetSoc: station.dischargeTargetSoc,
    chargeTargetSoc: station.chargeTargetSoc,
  };
}

/** Before-snapshot of a setting document (only the mutable `value`). */
function settingSnapshot(setting: {
  value?: unknown;
}): Record<string, unknown> {
  return { value: setting.value ?? null };
}

/** Before-snapshot of a user record, in stored field names. */
function userSnapshot(user: {
  name: string;
  isActive: boolean;
  isReporter: boolean;
  reportMode: "ping" | "event" | null;
  apiKey: string | null;
}): Record<string, unknown> {
  return {
    name: user.name,
    is_active: user.isActive,
    is_reporter: user.isReporter,
    report_mode: user.reportMode,
    api_key: user.apiKey,
  };
}

/** Before-snapshot of a message record, in stored field names. */
function messageSnapshot(message: {
  channelId: string | null;
  name: string | null;
  messageTemplate: string | null;
  shouldSendTemplate: string | null;
  timeoutTemplate: string | null;
  templateMacros: string | null;
  botId: string | null;
  enabled: boolean;
  language: string | null;
  migrated: boolean;
  stationIds: string[];
}): Record<string, unknown> {
  return {
    channel_id: message.channelId,
    name: message.name,
    message_template: message.messageTemplate,
    should_send_template: message.shouldSendTemplate,
    timeout_template: message.timeoutTemplate,
    template_macros: message.templateMacros,
    bot: message.botId,
    enabled: message.enabled,
    language: message.language,
    migrated: message.migrated,
    stations: message.stationIds,
  };
}

/** Mirrors `SettingResponse.from_model` (see `admin-read.service.ts`). */
function toSettingResponse(
  setting: Awaited<ReturnType<SettingsRepository["setValue"]>>,
) {
  if (setting === null) return null;
  return {
    key: setting.key,
    label: setting.label ?? {},
    description: setting.description ?? {},
    setting_type: setting.setting_type,
    default_value: setting.default_value ?? null,
    value: setting.value ?? null,
    validation: setting.validation ?? null,
    editable: setting.editable,
    category_id: setting.category_id ? String(setting.category_id) : "",
    created_at: setting.created_at ? setting.created_at.toISOString() : "",
    updated_at: setting.updated_at ? setting.updated_at.toISOString() : "",
  };
}
