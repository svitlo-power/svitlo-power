import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import {
  LoginHistoryDocument,
  LoginHistorySchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model, Types } from "mongoose";
import { documentId, LeanDocument, resolveLinkId } from "./repository.utils.js";

/** `LoginHistory` view. */
export interface LoginHistoryRecord {
  id: string;
  userId: string | null;
  loginTime: Date;
  ipAddress: string | null;
}

/**
 * Access to `login_history`.
 *
 * Mirrors `LoginHistoryRepository` from `back-end/app/repositories/implementations/
 * login_history.py`. History is always newest-first and is **not paginated**.
 */
@Injectable()
export class LoginHistoryRepository {
  constructor(
    @InjectModel("LoginHistory")
    private readonly model: Model<LoginHistoryDocument>,
  ) {}

  async getLoginHistory(userId: string): Promise<LoginHistoryRecord[]> {
    // Legacy stores `user_id` as an ObjectId (`PydanticObjectId`); a string
    // query never matches it, so convert when the id is a valid ObjectId.
    const documents = await this.model
      .find({ user_id: toObjectId(userId) })
      .sort({ login_time: -1 })
      .lean<LeanDocument<LoginHistorySchemaClass>[]>()
      .exec();
    return documents.map(toLoginHistoryRecord);
  }

  async addLoginHistory(
    userId: string,
    ipAddress: string | null = null,
  ): Promise<string> {
    const created = await this.model.create({
      user_id: toObjectId(userId),
      login_time: new Date(),
      ip_address: ipAddress,
    });
    return documentId(
      created.toObject() as LeanDocument<LoginHistorySchemaClass>,
    );
  }
}

function toObjectId(userId: string): Types.ObjectId | string {
  return Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;
}

function toLoginHistoryRecord(
  document: LeanDocument<LoginHistorySchemaClass>,
): LoginHistoryRecord {
  return {
    id: documentId(document),
    userId: resolveLinkId(document.user_id),
    loginTime: document.login_time,
    ipAddress: document.ip_address ?? null,
  };
}
