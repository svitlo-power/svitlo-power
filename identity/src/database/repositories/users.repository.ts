import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  normalizeRoles,
  rolesFromLegacyFlags,
  type IdentityRole,
} from "../../roles.js";
import { OidcPayloadSchemaClass } from "../schemas/oidc-payload.schema.js";
import {
  IdentityUserDocument,
  IdentityUserSchemaClass,
} from "../schemas/user.schema.js";

export interface IdentityUserRecord {
  id: string;
  sub: string;
  name: string;
  password: string | null;
  isActive: boolean;
  isReporter: boolean;
  isAdmin: boolean;
  roles: IdentityRole[];
  apiKey: string | null;
  reportMode: "ping" | "event" | null;
  passwordResetToken: string | null;
  resetTokenExpiration: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UserListFilters {
  name?: string;
  isActive?: boolean;
  isReporter?: boolean;
  role?: IdentityRole;
}

export interface NewIdentityUser {
  sub: string;
  name: string;
  password: string | null;
  is_active: boolean;
  is_reporter: boolean;
  is_admin: boolean;
  roles: IdentityRole[];
  api_key: string | null;
  password_reset_token: string | null;
  reset_token_expiration: Date | null;
  report_mode: "ping" | "event" | null;
}

export interface UpdateIdentityUser {
  name: string;
  is_active: boolean;
  is_reporter: boolean;
  is_admin?: boolean;
  roles?: IdentityRole[];
  report_mode: "ping" | "event" | null;
  api_key?: string | null;
  password_reset_token?: string | null;
  reset_token_expiration?: Date | null;
}

@Injectable()
export class UsersRepository {
  constructor(
    @InjectModel(IdentityUserSchemaClass.name)
    private readonly model: Model<IdentityUserDocument>,
    @InjectModel(OidcPayloadSchemaClass.name)
    private readonly oidcPayloadModel: Model<OidcPayloadSchemaClass>,
  ) {}

  async findBySub(sub: string): Promise<IdentityUserRecord | null> {
    const doc = await this.model.findOne({ sub }).lean().exec();
    return doc ? toRecord(doc) : null;
  }

  async findActiveBySub(sub: string): Promise<IdentityUserRecord | null> {
    const doc = await this.model
      .findOne({ sub, is_active: true })
      .lean()
      .exec();
    return doc ? toRecord(doc) : null;
  }

  async findActiveByName(name: string): Promise<IdentityUserRecord | null> {
    const doc = await this.model
      .findOne({ name, is_active: true })
      .lean()
      .exec();
    return doc ? toRecord(doc) : null;
  }

  async findById(
    id: string,
    activeOnly = true,
  ): Promise<IdentityUserRecord | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    const filter = activeOnly
      ? { _id: new Types.ObjectId(id), is_active: true }
      : { _id: new Types.ObjectId(id) };
    const doc = await this.model.findOne(filter).lean().exec();
    return doc ? toRecord(doc) : null;
  }

  async findUsers(
    filters: UserListFilters = {},
  ): Promise<IdentityUserRecord[]> {
    const query: Record<string, unknown> = {};
    if (filters.name) {
      query.name = new RegExp(escapeRegex(filters.name), "i");
    }
    if (filters.isActive !== undefined) query.is_active = filters.isActive;
    if (filters.isReporter !== undefined)
      query.is_reporter = filters.isReporter;
    if (filters.role !== undefined) query.roles = filters.role;

    const docs = await this.model.find(query).lean().exec();
    return docs.map(toRecord);
  }

  async createUser(data: NewIdentityUser): Promise<IdentityUserRecord> {
    const doc = await this.model.create(data);
    return toRecord(doc.toObject());
  }

  async updateUser(
    id: string,
    data: UpdateIdentityUser,
  ): Promise<IdentityUserRecord | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    const doc = await this.model
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), is_active: true },
        { $set: data },
        { returnDocument: "after" },
      )
      .lean()
      .exec();
    return doc ? toRecord(doc) : null;
  }

  async deleteUser(id: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) return false;
    const result = await this.model.deleteOne({
      _id: new Types.ObjectId(id),
      is_active: true,
    });
    return result.deletedCount > 0;
  }

  async saveApiKey(id: string, apiKey: string | null): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) return false;
    const result = await this.model.updateOne(
      { _id: new Types.ObjectId(id), is_active: true },
      { $set: { api_key: apiKey } },
    );
    return result.modifiedCount > 0 || result.matchedCount > 0;
  }

  async updatePasswordHash(id: string, password: string): Promise<void> {
    if (!Types.ObjectId.isValid(id)) return;
    await this.model
      .updateOne({ _id: new Types.ObjectId(id) }, { $set: { password } })
      .exec();
  }

  async findByResetToken(token: string): Promise<IdentityUserRecord | null> {
    const doc = await this.model
      .findOne({ password_reset_token: token })
      .lean()
      .exec();
    return doc ? toRecord(doc) : null;
  }

  async setPasswordResetToken(
    name: string,
    token: string,
    expiresAt: Date,
  ): Promise<boolean> {
    const result = await this.model
      .updateOne(
        { name, is_active: true },
        {
          $set: {
            password_reset_token: token,
            reset_token_expiration: expiresAt,
          },
        },
      )
      .exec();
    return result.matchedCount > 0;
  }

  async clearPasswordResetToken(name: string): Promise<boolean> {
    const result = await this.model
      .updateOne(
        { name, is_active: true },
        {
          $set: {
            password_reset_token: null,
            reset_token_expiration: null,
          },
        },
      )
      .exec();
    return result.matchedCount > 0;
  }

  async changePasswordByResetToken(
    token: string,
    password: string,
  ): Promise<IdentityUserRecord | null> {
    const doc = await this.model
      .findOneAndUpdate(
        { password_reset_token: token, is_active: true },
        {
          $set: {
            password,
            password_reset_token: null,
            reset_token_expiration: null,
          },
        },
        { returnDocument: "after" },
      )
      .lean()
      .exec();
    if (!doc) return null;
    const user = toRecord(doc);
    await this.revokeOidcPayloads(user.sub);
    return user;
  }

  async renameUser(
    id: string,
    name: string,
  ): Promise<IdentityUserRecord | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    const doc = await this.model
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), is_active: true },
        { $set: { name } },
        { returnDocument: "after" },
      )
      .lean()
      .exec();
    return doc ? toRecord(doc) : null;
  }

  async revokeOidcPayloads(accountId: string): Promise<void> {
    await this.oidcPayloadModel
      .deleteMany({ "payload.accountId": accountId })
      .exec();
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
    password: doc.password ?? null,
    isActive: doc.is_active,
    isReporter: doc.is_reporter,
    isAdmin: doc.is_admin,
    roles: documentRoles(doc),
    apiKey: doc.api_key ?? null,
    reportMode: doc.report_mode ?? null,
    passwordResetToken: doc.password_reset_token ?? null,
    resetTokenExpiration: doc.reset_token_expiration ?? null,
    lastLoginAt: doc.lastLoginAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Reads stored roles; legacy documents without `roles` are mapped from the
 * `is_admin` / `is_reporter` flags so both grants survive migration.
 */
function documentRoles(doc: IdentityUserSchemaClass): IdentityRole[] {
  const stored = normalizeRoles(doc.roles);
  if (stored.length > 0) return stored;
  return rolesFromLegacyFlags({
    isAdmin: doc.is_admin,
    isReporter: doc.is_reporter,
  });
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
