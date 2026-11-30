import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  DailyVisitCounterDocument,
  DailyVisitCounterSchemaClass,
  VisitCounterDocument,
  VisitCounterSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import { LeanDocument } from "./repository.utils.js";

/** All-time and today visit counts. */
export interface VisitStats {
  total: number;
  today: number;
}

/**
 * Access to `visit_counters` and `daily_visit_counters`.
 *
 * Mirrors `VisitsCounterRepository` from `back-end/app/repositories/implementations/
 * visits_counter.py`.
 *
 * Both counters are single documents that are read, incremented and written
 * back, so the increment is not atomic — the same race the legacy code has. It
 * is reproduced rather than fixed because this issue must not change behaviour.
 */
@Injectable()
export class VisitsCounterRepository {
  constructor(
    @InjectModel("VisitCounter")
    private readonly totalModel: Model<VisitCounterDocument>,
    @InjectModel("DailyVisitCounter")
    private readonly dailyModel: Model<DailyVisitCounterDocument>,
  ) {}

  /** Increments the all-time counter, creating the document if absent. */
  async increaseTotalVisitsCounter(): Promise<void> {
    const counter = await this.totalModel
      .findOne()
      .lean<LeanDocument<VisitCounterSchemaClass> | null>()
      .exec();
    if (counter === null) {
      await this.totalModel.create({ visits_count: 1 });
      return;
    }
    await this.totalModel.updateOne(
      { _id: counter._id },
      { $set: { visits_count: counter.visits_count + 1 } },
    );
  }

  /**
   * Increments the counter for `visitDate`, creating it if absent.
   *
   * The legacy code looks the document up with `DailyVisitCounter.date ==
   * visit_date`, an exact match on a date that is normally midnight.
   */
  async increaseDailyVisitsCounter(visitDate: Date): Promise<void> {
    const counter = await this.dailyModel
      .findOne({ date: visitDate })
      .lean<LeanDailyCounter | null>()
      .exec();
    if (counter === null) {
      await this.dailyModel.create({ date: visitDate, visits_count: 1 });
      return;
    }
    await this.dailyModel.updateOne(
      { _id: counter._id },
      { $set: { visits_count: counter.visits_count + 1 } },
    );
  }

  /**
   * Today's counters.
   *
   * `date.today()` in the legacy code is the server's **local** date, so the
   * daily lookup uses local midnight rather than UTC midnight.
   */
  async getTodayStats(): Promise<VisitStats> {
    const total = await this.totalModel
      .findOne()
      .lean<LeanDocument<VisitCounterSchemaClass> | null>()
      .exec();
    const today = startOfLocalDay(new Date());
    const daily = await this.dailyModel
      .findOne({ date: today })
      .lean<LeanDailyCounter | null>()
      .exec();

    return {
      total: total?.visits_count ?? 0,
      today: daily?.visits_count ?? 0,
    };
  }
}

type LeanDailyCounter = LeanDocument<DailyVisitCounterSchemaClass>;

function startOfLocalDay(value: Date): Date {
  const midnight = new Date(value);
  midnight.setHours(0, 0, 0, 0);
  return midnight;
}
