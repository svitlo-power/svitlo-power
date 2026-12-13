import { Module } from "@nestjs/common";
import { ConfigModule, ConfigType } from "@nestjs/config";
import { MongooseModule } from "@nestjs/mongoose";
import {
  AllowedChatSchema,
  AuditLogSchema,
  BotSchema,
  BuildingSchema,
  ChatRequestSchema,
  DailyVisitCounterSchema,
  ExtDataSchema,
  ExtDeviceSchema,
  LoginHistorySchema,
  MessageDeliverySchema,
  MessageSchema,
  OutagesScheduleSchema,
  PushDeviceSchema,
  PushTopicSchema,
  StationConnectionSchema,
  StationDataSchema,
  StationSchema,
  SystemSettingCategorySchema,
  SystemSettingSchema,
  UserSchema,
  VisitCounterSchema,
} from "@svitlo-power/shared-typescript/schemas";
import { processingConfig } from "../config/processing.config.js";

/**
 * Registers the Mongoose connection and every schema the service reads.
 *
 * Schemas live in `@svitlo-power/shared-typescript` so future services share
 * one definition of the Mongo documents.
 *
 * `autoIndex`/`autoCreate` stay off: the collections belong to the Python
 * back-end, and building the indexes declared on the shared schemas would write
 * to production during the shadow phase (and can fail on duplicate keys). Index
 * ownership remains with the Python back-end until Phase 9.
 */
@Module({
  imports: [
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [processingConfig.KEY],
      useFactory: (config: ConfigType<typeof processingConfig>) => ({
        uri: config.mongoUri,
        dbName: config.mongoDatabase,
        autoIndex: false,
        autoCreate: false,
      }),
    }),
    MongooseModule.forFeature([
      { name: "Building", schema: BuildingSchema },
      { name: "Station", schema: StationSchema },
      { name: "StationData", schema: StationDataSchema },
      { name: "ExtData", schema: ExtDataSchema },
      { name: "User", schema: UserSchema },
      { name: "SystemSetting", schema: SystemSettingSchema },
      { name: "SystemSettingCategory", schema: SystemSettingCategorySchema },
      { name: "OutagesSchedule", schema: OutagesScheduleSchema },
      { name: "Bot", schema: BotSchema },
      { name: "AllowedChat", schema: AllowedChatSchema },
      { name: "ChatRequest", schema: ChatRequestSchema },
      { name: "Message", schema: MessageSchema },
      { name: "MessageDelivery", schema: MessageDeliverySchema },
      { name: "ExtDevice", schema: ExtDeviceSchema },
      { name: "PushDevice", schema: PushDeviceSchema },
      { name: "PushTopic", schema: PushTopicSchema },
      { name: "StationConnection", schema: StationConnectionSchema },
      { name: "LoginHistory", schema: LoginHistorySchema },
      { name: "VisitCounter", schema: VisitCounterSchema },
      { name: "DailyVisitCounter", schema: DailyVisitCounterSchema },
      { name: "AuditLog", schema: AuditLogSchema },
    ]),
  ],
  exports: [MongooseModule],
})
export class DatabaseModule {}
