import { Module } from "@nestjs/common";
import { StateStoreService } from "./state-store.service.js";

@Module({
  providers: [StateStoreService],
  exports: [StateStoreService],
})
export class StateModule {}
