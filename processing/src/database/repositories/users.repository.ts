import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isObjectId } from "@svitlo-power/shared-typescript";
import {
  UserDocument,
  UserSchemaClass,
} from "@svitlo-power/shared-typescript/schemas";
import { Model } from "mongoose";
import { documentId, LeanDocument } from "./repository.utils.js";

/** Domain user view. Identity (JWT/OIDC) is out of Phase 6. */
export interface UserRecord {
  id: string;
  name: string;
  isActive: boolean;
  isReporter: boolean;
  isAdmin: boolean;
  reportMode: "ping" | "event" | null;
  hasApiKey: boolean;
  apiKey: string | null;
}

/**
 * Read-only access to `users`.
 *
 * Mirrors `UsersReadRepository` from `shared/python/shared/repositories/
 * implementations/users_read.py`. Every lookup filters on `is_active`, and the
 * list is **not paginated**.
 */
@Injectable()
export class UsersRepository {
  constructor(
    @InjectModel("User")
    private readonly model: Model<UserDocument>,
  ) {}

  async getUser(userName: string): Promise<UserRecord | null> {
    const document = await this.model
      .findOne({ is_active: true, name: userName })
      .lean<LeanDocument<UserSchemaClass> | null>()
      .exec();
    return document === null ? null : toUserRecord(document);
  }

  async getUsers(all: boolean): Promise<UserRecord[]> {
    const documents = await this.model
      .find(all ? {} : { is_active: true })
      .lean<LeanDocument<UserSchemaClass>[]>()
      .exec();
    return documents.map(toUserRecord);
  }

  async getUserById(userId: string): Promise<UserRecord | null> {
    if (!isObjectId(userId)) return null;
    const document = await this.model
      .findOne({ _id: userId, is_active: true })
      .lean<LeanDocument<UserSchemaClass> | null>()
      .exec();
    return document === null ? null : toUserRecord(document);
  }

  async getUserByResetToken(token: string): Promise<UserRecord | null> {
    const document = await this.model
      .findOne({ password_reset_token: token, is_active: true })
      .lean<LeanDocument<UserSchemaClass> | null>()
      .exec();
    return document === null ? null : toUserRecord(document);
  }
}

function toUserRecord(document: LeanDocument<UserSchemaClass>): UserRecord {
  return {
    id: documentId(document),
    name: document.name,
    isActive: document.is_active,
    isReporter: document.is_reporter,
    isAdmin: document.is_admin,
    reportMode: document.report_mode ?? null,
    hasApiKey: document.api_key !== null && document.api_key !== undefined,
    apiKey: document.api_key ?? null,
  };
}
