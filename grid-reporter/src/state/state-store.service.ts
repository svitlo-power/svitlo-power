import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname } from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { gridReporterConfig } from "../config/grid-reporter.config.js";

/** Last successfully reported station state, persisted per client. */
export interface StoredState {
  client_id: string;
  station_id: number;
  received_at: string;
  status: string;
  message: string | null;
  grid_state: boolean | null;
  grid_power: number | null;
  generation_power: number | null;
  consumption_power: number | null;
  battery_soc: number | null;
  battery_power: number | null;
  charge_power: number | null;
  discharge_power: number | null;
  purchase_power: number | null;
  wire_power: number | null;
  irradiate_intensity: number | null;
  last_update_time: number | null;
}

/**
 * File/directory JSON state store mirroring the Python `StateStore`:
 *
 * - file mode: one `{client_id: state}` map in `STATE_PATH`;
 * - directory mode: one `<client_id>.json` per client.
 *
 * A missing or corrupt file is treated as "no previous state".
 */
@Injectable()
export class StateStoreService {
  private readonly logger = new Logger(StateStoreService.name);
  private readonly path: string;
  private initializationError: Error | null = null;

  constructor(
    @Inject(gridReporterConfig.KEY)
    config: ConfigType<typeof gridReporterConfig>,
  ) {
    this.path = config.statePath;
    try {
      if (extname(this.path)) {
        mkdirSync(dirname(this.path), { recursive: true });
      } else {
        mkdirSync(this.path, { recursive: true });
      }
    } catch (error) {
      this.initializationError =
        error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        `Failed to prepare state store at ${this.path}: ${this.initializationError.message}`,
      );
    }
  }

  load(clientId: string): StoredState | null {
    if (this.isDirectory()) {
      return this.readJson(this.clientFilePath(clientId)) as StoredState | null;
    }
    const data = this.readJson(this.path);
    if (!isRecord(data)) return null;
    const value = data[clientId];
    return isRecord(value) ? (value as unknown as StoredState) : null;
  }

  save(clientId: string, state: StoredState): void {
    try {
      if (this.isDirectory()) {
        this.writeJson(this.clientFilePath(clientId), state);
        return;
      }
      const existing = this.readJson(this.path);
      const data: Record<string, unknown> = isRecord(existing)
        ? { ...existing }
        : {};
      data[clientId] = state;
      this.writeJson(this.path, data);
    } catch (error) {
      this.logger.error(
        `Failed to save state file ${this.path}: ${describe(error)}`,
      );
    }
  }

  health(): {
    status: "healthy" | "unhealthy";
    component: string;
    details?: Record<string, unknown>;
    message?: string;
  } {
    if (this.initializationError) {
      return {
        status: "unhealthy",
        component: "state_store",
        message: this.initializationError.message,
      };
    }
    return {
      status: "healthy",
      component: "state_store",
      details: { path: this.path },
    };
  }

  private isDirectory(): boolean {
    try {
      return statSync(this.path).isDirectory();
    } catch {
      return false;
    }
  }

  private clientFilePath(clientId: string): string {
    return `${this.path}/${clientId}.json`;
  }

  private readJson(path: string): unknown {
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, "utf8")) as unknown;
    } catch (error) {
      this.logger.error(
        `Failed to load state file ${path}: ${describe(error)}`,
      );
      return null;
    }
  }

  private writeJson(path: string, payload: unknown): void {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(payload, null, 2), "utf8");
    } catch (error) {
      this.logger.error(
        `Failed to save state file ${path}: ${describe(error)}`,
      );
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
