import { Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

/**
 * Public dashboard visit counters.
 *
 * `VisitCounter` (`visit_counters`) is a single document holding the all-time
 * total. `DailyVisitCounter` (`daily_visit_counters`) holds one document per
 * day, keyed by `date` at midnight.
 */
@Schema({ collection: "visit_counters", versionKey: false, strict: false })
export class VisitCounterSchemaClass {
  visits_count!: number;
}

export const VisitCounterSchema = SchemaFactory.createForClass(
  VisitCounterSchemaClass,
);

@Schema({
  collection: "daily_visit_counters",
  versionKey: false,
  strict: false,
})
export class DailyVisitCounterSchemaClass {
  visits_count!: number;
  date!: Date;
}

export const DailyVisitCounterSchema = SchemaFactory.createForClass(
  DailyVisitCounterSchemaClass,
);

DailyVisitCounterSchema.index({ date: 1 });

export type VisitCounterDocument = HydratedDocument<VisitCounterSchemaClass>;
export type DailyVisitCounterDocument =
  HydratedDocument<DailyVisitCounterSchemaClass>;
