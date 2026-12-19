import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  LoginHistoryDocument,
  LoginHistorySchemaClass,
} from "../schemas/login-history.schema.js";

export interface LoginHistoryEntry {
  id: string;
  userId: string;
  loginTime: Date;
  ipAddress: string | null;
}

@Injectable()
export class LoginHistoryRepository {
  private readonly logger = new Logger(LoginHistoryRepository.name);
  private collectionEnsured = false;

  constructor(
    @InjectModel(LoginHistorySchemaClass.name)
    private readonly model: Model<LoginHistoryDocument>,
  ) {}

  async recordLogin(
    userId: string,
    ipAddress: string | null = null,
    loginTime = new Date(),
  ): Promise<string> {
    await this.ensureCollection();
    const created = await this.model.create({
      user_id: new Types.ObjectId(userId),
      login_time: loginTime,
      ip_address: ipAddress,
    });
    return String(created._id);
  }

  async findByUserId(userId: string): Promise<LoginHistoryEntry[]> {
    await this.ensureCollection();
    if (!Types.ObjectId.isValid(userId)) return [];
    const docs = await this.model
      .find({ user_id: new Types.ObjectId(userId) })
      .sort({ login_time: -1 })
      .lean()
      .exec();
    return docs.map((doc) => ({
      id: String(doc._id),
      userId: String(doc.user_id),
      loginTime: doc.login_time,
      ipAddress: doc.ip_address ?? null,
    }));
  }

  private async ensureCollection(): Promise<void> {
    if (this.collectionEnsured) return;
    try {
      await this.model.db.createCollection("login_history", {
        timeseries: {
          timeField: "login_time",
          metaField: "user_id",
          granularity: "seconds",
        },
      });
    } catch (error) {
      // NamespaceExists: the collection is already there (created by an
      // earlier boot or by hand) — keep it as it is, but verify it really
      // is the timeseries collection the schema declares. A plain
      // collection here (implicitly created by an insert before this
      // guard existed, or created by hand) would silently lose timeseries
      // layout and retention forever.
      if ((error as { code?: number }).code !== 48) throw error;
      await this.warnIfNotTimeseries();
    }
    this.collectionEnsured = true;
  }

  private async warnIfNotTimeseries(): Promise<void> {
    // The native driver Db (Mongoose's listCollections drops `options`).
    const nativeDb = this.model.db.db as unknown as {
      listCollections: (filter: { name: string }) => {
        toArray: () => Promise<Array<{ options?: { timeseries?: unknown } }>>;
      };
    };
    const collections = await nativeDb
      .listCollections({ name: "login_history" })
      .toArray();
    const options = collections[0]?.options;
    if (!options?.timeseries) {
      this.logger.warn(
        "login_history exists but is not a timeseries collection; " +
          "login rows will be stored in a plain collection. Drop and " +
          "recreate it as timeseries (see LoginHistoryRepository) to restore " +
          "the intended layout.",
      );
    }
  }
}
