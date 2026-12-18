import { Injectable } from "@nestjs/common";
import { InjectConnection } from "@nestjs/mongoose";
// Type-only import: Mongoose does not export Connection as a runtime value in ESM.
import type { Connection as MongooseConnection } from "mongoose";
import {
  aggregateReadinessStatus,
  toCheckStatus,
} from "@svitlo-power/shared-typescript";

@Injectable()
export class HealthService {
  constructor(@InjectConnection() private readonly mongo: MongooseConnection) {}

  async readiness() {
    const checks = {
      mongo: toCheckStatus(this.mongo.readyState === 1),
    };
    return { status: aggregateReadinessStatus(checks), checks };
  }
}
