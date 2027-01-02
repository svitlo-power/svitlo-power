import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { BaseDeyeClient } from "@svitlo-power/shared-typescript";
import { ClientsService } from "../clients/clients.service.js";
import type { ClientConfig } from "../clients/client-config.js";
import { gridReporterConfig } from "../config/grid-reporter.config.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { ClientPollingService } from "./client-polling.service.js";

interface ScheduledClient {
  config: ClientConfig;
  signature: string;
  deye: BaseDeyeClient;
  timer: NodeJS.Timeout;
  intervalSeconds: number;
  inFlight: boolean;
}

export function clientSignature(config: ClientConfig): string {
  return JSON.stringify({
    clientId: config.clientId,
    stationId: config.stationId,
    deye: config.deye,
    pollInterval: config.pollInterval,
    extDataUrl: config.extDataUrl,
    extDataToken: config.extDataToken,
  });
}

export function resolvePollInterval(
  client: ClientConfig,
  globalPollInterval: number,
): number {
  return client.pollInterval && client.pollInterval > 0
    ? client.pollInterval
    : globalPollInterval;
}

/**
 * Per-client timer scheduler, replacing APScheduler's interval jobs:
 * an immediate first tick, no overlapping ticks per client, and periodic
 * clients.json reloads so adding/removing a reporter does not need a restart.
 */
@Injectable()
export class PollingScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(PollingScheduler.name);
  private readonly entries = new Map<string, ScheduledClient>();
  private reloadTimer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(gridReporterConfig.KEY)
    private readonly config: ConfigType<typeof gridReporterConfig>,
    private readonly clients: ClientsService,
    private readonly polling: ClientPollingService,
    private readonly metrics: MetricsService,
  ) {}

  onApplicationBootstrap(): void {
    this.reconcile(this.clients.reload());
    this.reloadTimer = setInterval(() => {
      try {
        this.reconcile(this.clients.reload());
      } catch (error) {
        this.logger.error(
          `Failed to reload clients: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }, this.config.clientsReloadInterval * 1000);
  }

  onModuleDestroy(): void {
    if (this.reloadTimer) {
      clearInterval(this.reloadTimer);
      this.reloadTimer = null;
    }
    for (const clientId of [...this.entries.keys()]) {
      this.stopClient(clientId);
    }
  }

  /** Diagnostic view used by tests and operational inspection. */
  getScheduledClients(): Array<{ clientId: string; intervalSeconds: number }> {
    return [...this.entries.values()].map((entry) => ({
      clientId: entry.config.clientId,
      intervalSeconds: entry.intervalSeconds,
    }));
  }

  reconcile(clients: ClientConfig[]): void {
    const wanted = new Map(clients.map((client) => [client.clientId, client]));

    for (const [clientId, entry] of [...this.entries.entries()]) {
      const next = wanted.get(clientId);
      if (!next) {
        this.stopClient(clientId);
        this.logger.log(`Client removed from config: ${clientId}`);
        continue;
      }
      if (clientSignature(next) !== entry.signature) {
        this.stopClient(clientId);
        this.startClient(next);
        this.logger.log(`Client config changed: ${clientId}`);
      }
    }

    for (const client of clients) {
      if (!this.entries.has(client.clientId)) {
        this.startClient(client);
      }
    }
  }

  async tick(clientId: string): Promise<void> {
    const entry = this.entries.get(clientId);
    if (!entry) return;
    const jobId = `client_poll_${clientId}`;
    if (entry.inFlight) {
      this.logger.warn(
        `Skipping tick for ${jobId}: previous tick still running`,
      );
      this.metrics.recordJobFailure(jobId, "max_instances");
      return;
    }
    entry.inFlight = true;
    const startedAt = performance.now();
    try {
      await this.polling.pollAndSync(entry.config, entry.deye);
      this.metrics.recordJobSuccess(jobId);
    } catch (error) {
      this.logger.error(
        `Job failed for client ${clientId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.metrics.recordJobFailure(
        jobId,
        error instanceof Error ? error.name : "unknown",
      );
    } finally {
      entry.inFlight = false;
      this.metrics.observeJobDuration(
        jobId,
        (performance.now() - startedAt) / 1000,
      );
    }
  }

  private startClient(client: ClientConfig): void {
    const intervalSeconds = resolvePollInterval(
      client,
      this.config.pollInterval,
    );
    const jobId = `client_poll_${client.clientId}`;
    this.metrics.ensureJob(jobId);
    const deye = new BaseDeyeClient(client.deye, {
      timeoutMs: this.config.httpTimeout * 1000,
    });
    const timer = setInterval(() => {
      void this.tick(client.clientId);
    }, intervalSeconds * 1000);
    this.entries.set(client.clientId, {
      config: client,
      signature: clientSignature(client),
      deye,
      timer,
      intervalSeconds,
      inFlight: false,
    });
    this.logger.log(`Created job ${jobId} with interval ${intervalSeconds}s`);
    // Immediate first tick, matching APScheduler's next_run_time on start.
    void this.tick(client.clientId);
  }

  private stopClient(clientId: string): void {
    const entry = this.entries.get(clientId);
    if (!entry) return;
    clearInterval(entry.timer);
    this.entries.delete(clientId);
    void entry.deye.shutdown();
  }
}
