import { Injectable } from "@nestjs/common";
import { ClientsService } from "../clients/clients.service.js";
import { StateStoreService } from "../state/state-store.service.js";

export type CheckStatus = "healthy" | "unhealthy";

export interface HealthCheck {
  status: CheckStatus;
  component: string;
  details?: Record<string, unknown>;
  message?: string;
}

const CRITICAL_CHECKS = ["deye_clients", "state_store"] as const;

@Injectable()
export class HealthService {
  constructor(
    private readonly clients: ClientsService,
    private readonly stateStore: StateStoreService,
  ) {}

  health() {
    const checks = {
      deye_clients: this.deyeClientsCheck(),
      state_store: this.stateStoreCheck(),
    };
    return {
      status: Object.values(checks).some(
        (check) => check.status === "unhealthy",
      )
        ? "unhealthy"
        : "healthy",
      checks,
      timestamp: new Date().toISOString(),
    };
  }

  readiness() {
    const checks = {
      deye_clients: this.deyeClientsCheck(),
      state_store: this.stateStoreCheck(),
    };
    const ready = CRITICAL_CHECKS.every(
      (name) => checks[name].status === "healthy",
    );
    return { status: ready ? "ready" : "not_ready", checks };
  }

  private deyeClientsCheck(): HealthCheck {
    try {
      return this.clients.health();
    } catch (error) {
      return {
        status: "unhealthy",
        component: "deye_clients",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private stateStoreCheck(): HealthCheck {
    try {
      return this.stateStore.health();
    } catch (error) {
      return {
        status: "unhealthy",
        component: "state_store",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
