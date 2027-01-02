import { Controller, Get, Res } from "@nestjs/common";
import { Response } from "express";
import { MetricsService } from "./metrics.service.js";

/**
 * Exposes `GET /metrics` on the application port (9099 in compose, the same
 * port the Python service served health and metrics on).
 */
@Controller()
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get("metrics")
  async getMetrics(@Res() response: Response): Promise<void> {
    response.setHeader("Content-Type", this.metrics.registry.contentType);
    response.send(await this.metrics.registry.metrics());
  }
}
