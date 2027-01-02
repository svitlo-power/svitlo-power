import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { loadClients } from "./clients-loader.js";
import type { ClientConfig } from "./client-config.js";
import { gridReporterConfig } from "../config/grid-reporter.config.js";

/**
 * Owns the in-memory client list. Reloading is non-fatal: a missing or empty
 * clients file leaves the service running with zero clients instead of
 * exiting (the Python service stopped on an empty list, which produced
 * restart loops on environments that mount clients later).
 */
@Injectable()
export class ClientsService {
  private readonly logger = new Logger(ClientsService.name);
  private clients: ClientConfig[] = [];
  private lastDiagnostics = new Set<string>();

  constructor(
    @Inject(gridReporterConfig.KEY)
    private readonly config: ConfigType<typeof gridReporterConfig>,
  ) {}

  /** Re-reads clients from disk and replaces the in-memory list. */
  reload(): ClientConfig[] {
    const result = loadClients({
      clientsPath: this.config.clientsPath,
      deyeBaseUrl: this.config.deyeBaseUrl || null,
    });

    // Log each diagnostic once so a missing file does not warn every reload.
    const diagnostics = new Set<string>();
    for (const warning of result.warnings) {
      diagnostics.add(`warn:${warning}`);
      if (!this.lastDiagnostics.has(`warn:${warning}`)) {
        this.logger.warn(warning);
      }
    }
    for (const error of result.errors) {
      diagnostics.add(`error:${error}`);
      if (!this.lastDiagnostics.has(`error:${error}`)) {
        this.logger.error(error);
      }
    }
    this.lastDiagnostics = diagnostics;

    if (result.clients.length === 0) {
      this.logger.warn(
        `No clients loaded from ${this.config.clientsPath}; continuing without polling jobs`,
      );
    }
    this.clients = result.clients;
    return this.clients;
  }

  list(): ClientConfig[] {
    return this.clients;
  }

  health(): {
    status: "healthy";
    component: string;
    details: Record<string, unknown>;
  } {
    return {
      status: "healthy",
      component: "deye_clients",
      details: { clients_loaded: this.clients.length },
    };
  }
}
