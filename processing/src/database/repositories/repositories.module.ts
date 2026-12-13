import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database.module.js";
import { RedisModule } from "../../infrastructure/redis/redis.module.js";
import { AuditLogRepository } from "./audit-log.repository.js";
import { BotsRepository } from "./bots.repository.js";
import { ChatsRepository } from "./chats.repository.js";
import { DashboardRepository } from "./dashboard.repository.js";
import { ExtDataRepository } from "./ext-data.repository.js";
import { ExtDevicesRepository } from "./ext-devices.repository.js";
import { LoginHistoryRepository } from "./login-history.repository.js";
import { MessageDeliveriesRepository } from "./message-deliveries.repository.js";
import { MessagesRepository } from "./messages.repository.js";
import { OutagesScheduleRepository } from "./outages-schedule.repository.js";
import { PushDevicesRepository } from "./push-devices.repository.js";
import { PushTopicsRepository } from "./push-topics.repository.js";
import { SettingsRepository } from "./settings.repository.js";
import { StationConnectionsRepository } from "./station-connections.repository.js";
import { StationsDataRepository } from "./stations-data.repository.js";
import { StationsRepository } from "./stations.repository.js";
import { UsersRepository } from "./users.repository.js";
import { VisitsCounterRepository } from "./visits-counter.repository.js";

/**
 * Every repository the service uses.
 *
 * The Phase 6.0 repositories mirror the Python `app/repositories` and
 * `shared/python/shared/repositories` interfaces so each capability issue is a
 * port plus a cutover rather than an infrastructure project. They are
 * registered but not yet called: nothing is cut over by this module.
 */
@Module({
  imports: [DatabaseModule, RedisModule],
  providers: [
    AuditLogRepository,
    DashboardRepository,
    StationsDataRepository,
    SettingsRepository,
    OutagesScheduleRepository,
    BotsRepository,
    ChatsRepository,
    ExtDataRepository,
    ExtDevicesRepository,
    LoginHistoryRepository,
    MessageDeliveriesRepository,
    MessagesRepository,
    PushDevicesRepository,
    PushTopicsRepository,
    StationConnectionsRepository,
    StationsDataRepository,
    StationsRepository,
    UsersRepository,
    VisitsCounterRepository,
  ],
  exports: [
    AuditLogRepository,
    DashboardRepository,
    StationsDataRepository,
    StationsRepository,
    SettingsRepository,
    OutagesScheduleRepository,
    BotsRepository,
    ChatsRepository,
    ExtDataRepository,
    ExtDevicesRepository,
    LoginHistoryRepository,
    MessageDeliveriesRepository,
    MessagesRepository,
    PushDevicesRepository,
    PushTopicsRepository,
    StationConnectionsRepository,
    UsersRepository,
    VisitsCounterRepository,
  ],
})
export class RepositoriesModule {}
