import { Inject, Injectable } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import {
  Counter,
  Gauge,
  Registry,
  collectDefaultMetrics,
} from "@prometheus-io/client";
import { identityConfig } from "../config/identity.config.js";

/**
 * Owns the Prometheus registry for the Identity Service.
 * Exported on a dedicated metrics port (`METRICS_PORT`, default 9094) so
 * Prometheus scrapes are isolated from OIDC/auth routes.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  private readonly tokenIssued = new Counter({
    name: "identity_tokens_issued_total",
    help: "Total number of tokens issued by grant type and outcome",
    labelNames: ["grant_type", "result"],
    registers: [this.registry],
  });

  private readonly tokenExchangeTotal = new Counter({
    name: "identity_token_exchange_total",
    help: "Total number of RFC 8693 token exchange requests by outcome",
    labelNames: ["result"],
    registers: [this.registry],
  });

  constructor(
    @Inject(identityConfig.KEY) config: ConfigType<typeof identityConfig>,
  ) {
    collectDefaultMetrics({ register: this.registry });
    new Gauge({
      name: "service_version_info",
      help: "Service version information",
      labelNames: ["service", "version"],
      registers: [this.registry],
    })
      .labels({ service: "identity", version: config.version })
      .set(1);
  }

  recordTokenIssued(grantType: string, result: "success" | "error"): void {
    this.tokenIssued.labels({ grant_type: grantType, result }).inc();
  }

  recordTokenExchange(result: "success" | "error"): void {
    this.tokenExchangeTotal.labels({ result }).inc();
  }
}
