import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { processingConfig } from "../config/processing.config.js";
import { InternalTokenGuard } from "./internal-token.guard.js";
import { InternalReadController } from "./internal-read.controller.js";
import { BotsRepository } from "../database/repositories/bots.repository.js";
import { ChatsRepository } from "../database/repositories/chats.repository.js";
import { DashboardRepository } from "../database/repositories/dashboard.repository.js";
import { ExtDevicesRepository } from "../database/repositories/ext-devices.repository.js";
import { LoginHistoryRepository } from "../database/repositories/login-history.repository.js";
import { MessageDeliveriesRepository } from "../database/repositories/message-deliveries.repository.js";
import { MessagesRepository } from "../database/repositories/messages.repository.js";
import { PushTopicsRepository } from "../database/repositories/push-topics.repository.js";
import { SettingsRepository } from "../database/repositories/settings.repository.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import { StationsDataRepository } from "../database/repositories/stations-data.repository.js";
import { UsersRepository } from "../database/repositories/users.repository.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { TelegramSender } from "../messages/delivery/telegram-sender.js";
import { MessageDeliverController } from "./message-deliver.controller.js";
import { MessageDeliveryService } from "../messages/delivery/message-delivery.service.js";
import { MessageRenderService } from "../messages/delivery/message-render.service.js";
import { MessageSenderRegistry } from "../messages/delivery/message-sender-registry.js";
import { MessagePreviewController } from "./message-preview.controller.js";
import { MessagePreviewService } from "./message-preview.service.js";
import { AdminMutationController } from "./admin-mutation.controller.js";
import { AdminMutationService } from "./admin-mutation.service.js";
import { AdminReadController } from "./admin-read.controller.js";
import { AdminReadService } from "./admin-read.service.js";
import { TelegramInfoService } from "../messages/delivery/telegram-info.service.js";
import { TelegramWebhookService } from "../messages/delivery/telegram-webhook.service.js";
import { PushDevicesController } from "./push-devices.controller.js";
import { StationSyncController } from "./station-sync.controller.js";
import { StationSyncService } from "../stations/station-sync.service.js";
import { StationsRepository } from "../database/repositories/stations.repository.js";
import { RefreshCoordinator } from "../triggers/refresh-coordinator.service.js";
import { ProcessingLease } from "../lease/processing-lease.service.js";
import { DEYE_POLLING_LEASE } from "../tokens.js";

/**
 * Declares the `/internal/v1` surface **without** the infrastructure modules.
 *
 * `AppModule` imports `DatabaseModule` and `RedisModule` transitively, whose
 * factories open real Mongo and Redis connections during `NestFactory.create`.
 * Generating the OpenAPI document must not need either, so the contract
 * exporter composes this module instead: the same controllers and the same
 * `InternalTokenGuard`, with the repositories replaced by inert providers.
 *
 * The guard is part of the contract — it is what makes every route answer
 * `401`, which the document advertises.
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, load: [processingConfig] })],
  controllers: [
    InternalReadController,
    AdminReadController,
    AdminMutationController,
    MessagePreviewController,
    MessageDeliverController,
    StationSyncController,
    PushDevicesController,
  ],
  providers: [
    { provide: BotsRepository, useValue: {} },
    { provide: ChatsRepository, useValue: {} },
    { provide: DashboardRepository, useValue: {} },
    { provide: ExtDevicesRepository, useValue: {} },
    { provide: LoginHistoryRepository, useValue: {} },
    { provide: MessageDeliveriesRepository, useValue: {} },
    { provide: MessagesRepository, useValue: {} },
    { provide: PushTopicsRepository, useValue: {} },
    { provide: SettingsRepository, useValue: {} },
    { provide: StationConnectionsRepository, useValue: {} },
    { provide: StationsDataRepository, useValue: {} },
    { provide: UsersRepository, useValue: {} },
    { provide: MessagePreviewService, useValue: {} },
    { provide: AdminReadService, useValue: {} },
    { provide: AdminMutationService, useValue: {} },
    { provide: TelegramInfoService, useValue: {} },
    { provide: TelegramWebhookService, useValue: {} },
    { provide: StationSyncService, useValue: {} },
    { provide: StationsRepository, useValue: {} },
    { provide: RefreshCoordinator, useValue: {} },
    { provide: DEYE_POLLING_LEASE, useValue: {} as ProcessingLease },
    { provide: MessageDeliveryService, useValue: {} },
    { provide: MessageRenderService, useValue: {} },
    { provide: MessageSenderRegistry, useValue: {} },
    { provide: TelegramSender, useValue: {} },
    { provide: MetricsService, useValue: {} },
    { provide: APP_GUARD, useClass: InternalTokenGuard },
  ],
})
export class InternalContractModule {}
