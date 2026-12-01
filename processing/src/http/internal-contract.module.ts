import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { processingConfig } from "../config/processing.config.js";
import { InternalTokenGuard } from "./internal-token.guard.js";
import { InternalReadController } from "./internal-read.controller.js";
import { BotsRepository } from "../database/repositories/bots.repository.js";
import { ChatsRepository } from "../database/repositories/chats.repository.js";
import { ExtDevicesRepository } from "../database/repositories/ext-devices.repository.js";
import { LoginHistoryRepository } from "../database/repositories/login-history.repository.js";
import { MessagesRepository } from "../database/repositories/messages.repository.js";
import { PushTopicsRepository } from "../database/repositories/push-topics.repository.js";
import { StationConnectionsRepository } from "../database/repositories/station-connections.repository.js";
import { UsersRepository } from "../database/repositories/users.repository.js";

/**
 * Declares the `/internal/v1` surface **without** the infrastructure modules.
 *
 * `AppModule` imports `DatabaseModule` and `RedisModule` transitively, whose
 * factories open real Mongo and Redis connections during `NestFactory.create`.
 * Generating the OpenAPI document must not need either, so the contract
 * exporter composes this module instead: the same controller and the same
 * `InternalTokenGuard`, with the repositories replaced by inert providers.
 *
 * The guard is part of the contract — it is what makes every route answer
 * `401`, which the document advertises.
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, load: [processingConfig] })],
  controllers: [InternalReadController],
  providers: [
    { provide: BotsRepository, useValue: {} },
    { provide: ChatsRepository, useValue: {} },
    { provide: ExtDevicesRepository, useValue: {} },
    { provide: LoginHistoryRepository, useValue: {} },
    { provide: MessagesRepository, useValue: {} },
    { provide: PushTopicsRepository, useValue: {} },
    { provide: StationConnectionsRepository, useValue: {} },
    { provide: UsersRepository, useValue: {} },
    { provide: APP_GUARD, useClass: InternalTokenGuard },
  ],
})
export class InternalContractModule {}
