import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { OBJECT_ID_PATTERN } from "@svitlo-power/shared-typescript";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { identityConfig } from "../config/identity.config.js";
import {
  LoginHistoryRepository,
  type LoginHistoryEntry,
} from "../database/repositories/login-history.repository.js";
import {
  UsersRepository,
  type IdentityUserRecord,
  type UserListFilters,
} from "../database/repositories/users.repository.js";
import { IdentitySigningService } from "../oidc/identity-signing.service.js";
import { hashPassword } from "../oidc/password.js";
import {
  ADMIN_ROLE,
  normalizeRoles,
  REPORTER_ROLE,
  rolesFromIsReporter,
  type IdentityRole,
} from "../roles.js";
import type {
  ChangePasswordRequestDto,
  RecordLoginRequestDto,
  SaveUserRequestDto,
} from "./internal-users.dto.js";

@Injectable()
export class InternalUsersService {
  constructor(
    @Inject(identityConfig.KEY)
    private readonly config: ConfigType<typeof identityConfig>,
    private readonly users: UsersRepository,
    private readonly loginHistory: LoginHistoryRepository,
    private readonly signing: IdentitySigningService,
  ) {}

  async listUsers(filters: UserListFilters = {}) {
    return (await this.users.findUsers(filters)).map(toSafeUser);
  }

  async getUser(id: string) {
    const user = await this.users.findById(id);
    return user ? toSafeUser(user) : null;
  }

  async getUserByName(name: string) {
    const user = await this.users.findActiveByName(name);
    return user ? { id: user.id, name: user.name } : null;
  }

  async getUserBySub(sub: string) {
    const user = await this.users.findActiveBySub(sub);
    return user ? toSafeUser(user) : null;
  }

  async getLookupValues(name: string) {
    if (name !== "user" && name !== "reporter_user") return [];
    const users = await this.users.findUsers({
      isReporter: name === "reporter_user" ? true : undefined,
    });
    return users.map((user) => ({ value: user.id, text: user.name }));
  }

  async createUser(body: SaveUserRequestDto) {
    const roles =
      body.roles !== undefined
        ? normalizeRoles(body.roles)
        : rolesFromIsReporter(body.isReporter);
    const isReporter = roles.includes(REPORTER_ROLE);
    const reset = isReporter ? null : createPasswordResetToken();
    try {
      const user = await this.users.createUser({
        sub: randomUUID(),
        name: body.name,
        password: null,
        is_active: body.isActive,
        is_reporter: isReporter,
        is_admin: roles.includes(ADMIN_ROLE),
        roles,
        api_key: null,
        password_reset_token: reset?.token ?? null,
        reset_token_expiration: reset?.expiresAt ?? null,
        report_mode: isReporter ? (body.reportMode ?? null) : null,
      });
      return { id: user.id, resetToken: reset?.token ?? null };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException("User name already exists");
      }
      throw error;
    }
  }

  async startPasswordReset(name: string, hours = 3) {
    const user = await this.users.findActiveByName(name);
    if (!user) throw new NotFoundException("User not found");
    const reset = createPasswordResetToken(hours);
    if (
      !(await this.users.setPasswordResetToken(
        user.name,
        reset.token,
        reset.expiresAt,
      ))
    ) {
      throw new NotFoundException("User not found");
    }
    return { resetToken: reset.token };
  }

  async cancelPasswordReset(name: string) {
    if (!(await this.users.clearPasswordResetToken(name))) {
      throw new NotFoundException("User not found");
    }
    return { success: true };
  }

  async changePassword(body: ChangePasswordRequestDto) {
    const user = await this.users.findByResetToken(body.resetToken);
    if (!user) throw new NotFoundException("Cannot find user");
    const expiration = user.resetTokenExpiration;
    if (!expiration || expiration.getTime() < Date.now()) {
      await this.users.clearPasswordResetToken(user.name);
      throw new BadRequestException("Invalid token");
    }
    const hashed = await hashPassword(body.newPassword);
    const updated = await this.users.changePasswordByResetToken(
      body.resetToken,
      hashed,
    );
    if (!updated) throw new BadRequestException("Invalid token");
    return { success: true };
  }

  async renameUser(id: string, name: string) {
    try {
      const updated = await this.users.renameUser(id, name);
      if (!updated) throw new NotFoundException("User not found");
      return { success: true, id: updated.id };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException("User name already exists");
      }
      throw error;
    }
  }

  async updateUser(id: string, body: SaveUserRequestDto) {
    const existing = await this.users.findById(id);
    if (!existing) throw new NotFoundException("User not found");

    const roles = resolveUpdatedRoles(existing.roles, body);
    const isReporter = roles.includes(REPORTER_ROLE);

    try {
      const updated = await this.users.updateUser(id, {
        name: body.name,
        is_active: body.isActive,
        is_reporter: isReporter,
        is_admin: roles.includes(ADMIN_ROLE),
        roles,
        report_mode: isReporter ? (body.reportMode ?? null) : null,
        ...(!isReporter
          ? {
              api_key: null,
              ...(existing.isReporter
                ? {
                    password_reset_token: null,
                    reset_token_expiration: null,
                  }
                : {}),
            }
          : {}),
      });
      if (!updated) throw new NotFoundException("User not found");
      return { success: true, id: updated.id };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException("User name already exists");
      }
      throw error;
    }
  }

  async deleteUser(id: string) {
    if (!(await this.users.deleteUser(id))) {
      throw new NotFoundException("User not found");
    }
    return { success: true };
  }

  async createReporterToken(id: string) {
    const user = await this.users.findById(id);
    if (!user) throw new NotFoundException("User not found");
    const token = user.isReporter
      ? this.config.adminUiOidcEnabled
        ? await this.signing.signReporterToken({
            userId: user.sub,
            userName: user.name,
            roles: user.roles,
            reportMode: user.reportMode,
          })
        : createLegacyReporterJwt(user.name, this.config.jwtSecretKey)
      : generateApiToken();
    if (!(await this.users.saveApiKey(id, token))) {
      throw new NotFoundException("User not found");
    }
    return { token };
  }

  async deleteReporterToken(id: string) {
    const user = await this.users.findById(id);
    if (!user) throw new NotFoundException("User not found");
    if (!(await this.users.saveApiKey(id, null))) {
      throw new NotFoundException("User not found");
    }
    return { success: true };
  }

  async getLoginHistory(userId: string): Promise<LoginHistoryEntry[]> {
    if (!OBJECT_ID_PATTERN.test(userId)) {
      throw new BadRequestException("Invalid user ID");
    }
    return this.loginHistory.findByUserId(userId);
  }

  async recordLogin(body: RecordLoginRequestDto) {
    if (!(await this.users.findById(body.userId))) {
      throw new NotFoundException("User not found");
    }
    const loginTime = body.loginTime ? new Date(body.loginTime) : new Date();
    const id = await this.loginHistory.recordLogin(
      body.userId,
      body.ipAddress ?? null,
      loginTime,
    );
    return {
      id,
      userId: body.userId,
      loginTime: loginTime.toISOString(),
      ipAddress: body.ipAddress ?? null,
    };
  }
}

function resolveUpdatedRoles(
  existingRoles: IdentityRole[],
  body: SaveUserRequestDto,
): IdentityRole[] {
  if (body.roles !== undefined) return normalizeRoles(body.roles);

  const derived = rolesFromIsReporter(body.isReporter);
  // Preserve a role that the binary legacy admin UI cannot express when the
  // reporter flag is not being changed (e.g. a combined admin+reporter user).
  if (
    existingRoles.includes(REPORTER_ROLE) === body.isReporter &&
    existingRoles.includes(ADMIN_ROLE) &&
    !derived.includes(ADMIN_ROLE)
  ) {
    derived.push(ADMIN_ROLE);
  }
  return derived;
}

function toSafeUser(user: IdentityUserRecord) {
  return {
    id: user.id,
    name: user.name,
    isActive: user.isActive,
    isReporter: user.isReporter,
    roles: user.roles,
    hasApiKey: user.apiKey !== null,
    reportMode: user.reportMode,
  };
}

function createPasswordResetToken(hours = 3) {
  return {
    token: randomBytes(48).toString("base64url"),
    expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000),
  };
}

function generateApiToken(length = 64): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes = randomBytes(length);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

function createLegacyReporterJwt(userName: string, secretKey: string): string {
  if (!secretKey) {
    throw new Error(
      "JWT_SECRET_KEY is not configured; refusing to mint a reporter token",
    );
  }
  const base64Url = (value: string | Buffer) =>
    Buffer.from(value)
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({
      sub: userName,
      type: "access",
      iat: Math.floor(Date.now() / 1000),
      is_reporter: true,
    }),
  );
  const signature = base64Url(
    createHmac("sha256", secretKey).update(`${header}.${payload}`).digest(),
  );
  return `${header}.${payload}.${signature}`;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === 11000
  );
}
