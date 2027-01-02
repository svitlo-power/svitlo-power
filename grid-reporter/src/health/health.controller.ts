import { Controller, Get, Res } from "@nestjs/common";
import { Response } from "express";
import { HealthService } from "./health.service.js";

/**
 * Unauthenticated probes (this service has no other HTTP surface).
 * Following the Processing convention, a not-ready service answers 503 so
 * the compose healthcheck fails visibly instead of reporting a false ready.
 */
@Controller("health")
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get("live")
  liveness() {
    return { status: "alive" };
  }

  @Get("ready")
  readiness(@Res({ passthrough: true }) response: Response) {
    const result = this.health.readiness();
    if (result.status !== "ready") response.status(503);
    return { ...result, timestamp: Date.now() / 1000 };
  }

  @Get()
  getHealth() {
    return this.health.health();
  }
}
