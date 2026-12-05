import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { processingConfig } from "../config/processing.config.js";
import { MetricsService } from "../metrics/metrics.service.js";
import {
  MessageDeliveryJob,
  type DeliveryTickResult,
} from "../messages/delivery/message-delivery.job.js";

export const MESSAGE_DELIVERY_JOB_NAME = "message-delivery";

/**
 * Owns the recurring message delivery schedule.
 *
 * The job body is thin: it delegates to {@link MessageDeliveryJob}, which holds
 * the Redis lease that makes the work single-writer across replicas.
 */
@Injectable()
export class MessageDeliveryScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(MessageDeliveryScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  /** Overlap guard, so a slow tick cannot overlap the next one. */
  private running = false;

  constructor(
    @Inject(processingConfig.KEY)
    private readonly config: ConfigType<typeof processingConfig>,
    private readonly job: MessageDeliveryJob,
    private readonly metrics: MetricsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.capabilities.messageDelivery) {
      this.logger.log(
        "Message delivery disabled: the back-end owns delivery (FEATURE_MESSAGE_DELIVERY_PROCESSING is off)",
      );
      return;
    }
    this.timer = this.job.schedule(60_000, () => this.runExclusive());
    this.logger.log("Message delivery scheduled every 60s");
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs one tick unless a previous one is still in flight. */
  async runExclusive(): Promise<DeliveryTickResult | null> {
    if (this.running) {
      this.logger.warn("Skipping message delivery tick: already running");
      return null;
    }
    this.running = true;
    const startedAt = Date.now();
    try {
      const result = await this.job.run();
      this.metrics.jobExecution(
        MESSAGE_DELIVERY_JOB_NAME,
        "ok",
        (Date.now() - startedAt) / 1000,
      );
      return result;
    } catch (error) {
      this.metrics.jobExecution(
        MESSAGE_DELIVERY_JOB_NAME,
        "error",
        (Date.now() - startedAt) / 1000,
      );
      this.logger.error(
        `Scheduled message delivery failed: ${(error as Error).message}`,
      );
      return null;
    } finally {
      this.running = false;
    }
  }

  /** Overlap guard state, exposed for diagnostics and tests. */
  get isRunning(): boolean {
    return this.running;
  }
}
