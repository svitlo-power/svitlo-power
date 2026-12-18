import { Injectable } from "@nestjs/common";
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
  constructor(
    @InjectModel(LoginHistorySchemaClass.name)
    private readonly model: Model<LoginHistoryDocument>,
  ) {}

  async recordLogin(
    userId: string,
    ipAddress: string | null = null,
  ): Promise<string> {
    const created = await this.model.create({
      user_id: new Types.ObjectId(userId),
      login_time: new Date(),
      ip_address: ipAddress,
    });
    return String(created._id);
  }

  async findByUserId(userId: string): Promise<LoginHistoryEntry[]> {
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
}
