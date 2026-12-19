import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  IdentityUserDocument,
  IdentityUserSchemaClass,
} from "../schemas/user.schema.js";

export interface IdentityUserRecord {
  id: string;
  sub: string;
  name: string;
  password: string;
  isActive: boolean;
  isReporter: boolean;
  isAdmin: boolean;
  apiKey: string | null;
  reportMode: "ping" | "event" | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class UsersRepository {
  constructor(
    @InjectModel(IdentityUserSchemaClass.name)
    private readonly model: Model<IdentityUserDocument>,
  ) {}

  async findBySub(sub: string): Promise<IdentityUserRecord | null> {
    const doc = await this.model.findOne({ sub }).lean().exec();
    return doc ? toRecord(doc) : null;
  }

  async findActiveByName(name: string): Promise<IdentityUserRecord | null> {
    const doc = await this.model
      .findOne({ name, is_active: true })
      .lean()
      .exec();
    return doc ? toRecord(doc) : null;
  }

  async recordLogin(userId: string): Promise<void> {
    if (!Types.ObjectId.isValid(userId)) return;
    await this.model
      .updateOne({ _id: userId }, { $set: { lastLoginAt: new Date() } })
      .exec();
  }
}

function toRecord(doc: IdentityUserSchemaClass): IdentityUserRecord {
  return {
    id: String(doc._id),
    sub: doc.sub,
    name: doc.name,
    password: doc.password,
    isActive: doc.is_active,
    isReporter: doc.is_reporter,
    isAdmin: doc.is_admin,
    apiKey: doc.api_key ?? null,
    reportMode: doc.report_mode ?? null,
    lastLoginAt: doc.lastLoginAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}
