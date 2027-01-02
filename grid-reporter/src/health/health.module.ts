import { Module } from "@nestjs/common";
import { ClientsModule } from "../clients/clients.module.js";
import { StateModule } from "../state/state.module.js";
import { HealthController } from "./health.controller.js";
import { HealthService } from "./health.service.js";

@Module({
  imports: [ClientsModule, StateModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
