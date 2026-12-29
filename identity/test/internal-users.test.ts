import assert from "node:assert/strict";
import "reflect-metadata";
import { after, before, describe, it } from "node:test";
import { ConfigModule } from "@nestjs/config";
import { ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { randomBytes } from "node:crypto";
import { identityConfig } from "../src/config/identity.config.js";
import {
  LoginHistoryRepository,
  type LoginHistoryEntry,
} from "../src/database/repositories/login-history.repository.js";
import {
  UsersRepository,
  type IdentityUserRecord,
  type NewIdentityUser,
  type UpdateIdentityUser,
  type UserListFilters,
} from "../src/database/repositories/users.repository.js";
import { InternalTokenGuard } from "../src/internal/internal-token.guard.js";
import { InternalUsersController } from "../src/internal/internal-users.controller.js";
import { InternalUsersService } from "../src/internal/internal-users.service.js";
import { IdentitySigningService } from "../src/oidc/identity-signing.service.js";

const userId = "507f1f77bcf86cd799439011";
const internalToken = "internal-user-test-token";

describe("Identity internal user API", () => {
  let app: NestExpressApplication;
  let baseUrl: string;
  let users: IdentityUserRecord[];
  let loginEvents: LoginHistoryEntry[];
  let nextId: number;
  let failApiKeySave: boolean;

  before(async () => {
    nextId = 1;
    failApiKeySave = false;
    users = [
      {
        id: userId,
        sub: "11111111-2222-3333-4444-555555555555",
        name: "admin@example.com",
        password: "$argon2id$private-hash",
        isActive: true,
        isReporter: false,
        isAdmin: true,
        roles: ["admin"],
        apiKey: "stored-secret-api-key",
        reportMode: null,
        passwordResetToken: null,
        resetTokenExpiration: null,
        lastLoginAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    loginEvents = [];

    const fakeUsers = {
      async findBySub(sub: string) {
        return users.find((user) => user.sub === sub) ?? null;
      },
      async findActiveBySub(sub: string) {
        return users.find((user) => user.sub === sub && user.isActive) ?? null;
      },
      async findActiveByName(name: string) {
        return (
          users.find((user) => user.name === name && user.isActive) ?? null
        );
      },
      async findById(id: string) {
        return users.find((user) => user.id === id && user.isActive) ?? null;
      },
      async findUsers(filters: UserListFilters = {}) {
        return users.filter(
          (user) =>
            (filters.name === undefined ||
              user.name.toLowerCase().includes(filters.name.toLowerCase())) &&
            (filters.isActive === undefined ||
              user.isActive === filters.isActive) &&
            (filters.isReporter === undefined ||
              user.isReporter === filters.isReporter),
        );
      },
      async createUser(data: NewIdentityUser) {
        const user: IdentityUserRecord = {
          id: randomBytes(12).toString("hex"),
          sub: data.sub,
          name: data.name,
          password: data.password,
          isActive: data.is_active,
          isReporter: data.is_reporter,
          isAdmin: data.is_admin,
          roles: data.roles,
          apiKey: data.api_key,
          reportMode: data.report_mode,
          passwordResetToken: data.password_reset_token,
          resetTokenExpiration: data.reset_token_expiration,
          lastLoginAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        users.push(user);
        return user;
      },
      async updateUser(id: string, data: UpdateIdentityUser) {
        const user = users.find((item) => item.id === id && item.isActive);
        if (!user) return null;
        user.name = data.name;
        user.isActive = data.is_active;
        user.isReporter = data.is_reporter;
        user.isAdmin = data.is_admin ?? user.isAdmin;
        if (data.roles) user.roles = data.roles;
        user.reportMode = data.report_mode;
        if ("api_key" in data) user.apiKey = data.api_key ?? null;
        return user;
      },
      async deleteUser(id: string) {
        const index = users.findIndex(
          (item) => item.id === id && item.isActive,
        );
        if (index < 0) return false;
        users.splice(index, 1);
        return true;
      },
      async saveApiKey(id: string, apiKey: string | null) {
        if (failApiKeySave) return false;
        const user = users.find((item) => item.id === id && item.isActive);
        if (!user) return false;
        user.apiKey = apiKey;
        return true;
      },
      async updatePasswordHash() {},
    };

    const fakeLoginHistory = {
      async findByUserId(id: string) {
        return loginEvents.filter((entry) => entry.userId === id);
      },
      async recordLogin(
        id: string,
        ipAddress: string | null,
        loginTime = new Date(),
      ) {
        const entry = {
          id: `login-${nextId++}`,
          userId: id,
          loginTime,
          ipAddress,
        };
        loginEvents.unshift(entry);
        return entry.id;
      },
    };

    const config = {
      ...identityConfig(),
      internalApiToken: internalToken,
      jwtSecretKey: "reporter-test-secret",
      adminUiOidcEnabled: true,
    };
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [identityConfig],
        }),
      ],
      controllers: [InternalUsersController],
      providers: [
        InternalUsersService,
        InternalTokenGuard,
        IdentitySigningService,
        { provide: UsersRepository, useValue: fakeUsers },
        { provide: LoginHistoryRepository, useValue: fakeLoginHistory },
      ],
    })
      .overrideProvider(identityConfig.KEY)
      .useValue(config)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await app.close();
  });

  async function get(path: string, token?: string) {
    return fetch(`${baseUrl}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  async function post(path: string, body: unknown, token = internalToken) {
    return fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  it("fails closed for missing and incorrect service credentials", async () => {
    assert.equal((await get("/internal/v1/users")).status, 401);
    assert.equal(
      (await get("/internal/v1/users", "incorrect-token")).status,
      401,
    );
  });

  it("lists and projects users without returning stored API or password secrets", async () => {
    const response = await get(
      "/internal/v1/users?name=ADMIN&isActive=true",
      internalToken,
    );
    assert.equal(response.status, 200);
    const [user] = (await response.json()) as Array<Record<string, unknown>>;
    assert.equal(user.id, userId);
    assert.equal(user.hasApiKey, true);
    assert.equal("apiKey" in user, false);
    assert.equal("isAdmin" in user, false);
    assert.deepEqual(user.roles, ["admin"]);
    assert.equal("password" in user, false);
    assert.equal("password_reset_token" in user, false);
  });

  it("enforces reporter reportMode rules and returns a one-time reset token", async () => {
    const missingMode = await post("/internal/v1/users", {
      name: "missing-mode",
      isActive: true,
      isReporter: true,
    });
    assert.equal(missingMode.status, 400);

    const modeForNonReporter = await post("/internal/v1/users", {
      name: "invalid-mode",
      isActive: true,
      isReporter: false,
      reportMode: "event",
    });
    assert.equal(modeForNonReporter.status, 400);

    const response = await post("/internal/v1/users", {
      name: "new-user@example.com",
      isActive: true,
      isReporter: false,
      reportMode: null,
    });
    assert.equal(response.status, 201);
    const created = (await response.json()) as {
      id: string;
      resetToken: string;
    };
    assert.ok(created.id);
    assert.ok(created.resetToken);
    const stored = users.find((user) => user.id === created.id);
    assert.equal(stored?.password, null);
    assert.equal(stored?.isAdmin, true);
    assert.equal(stored?.reportMode, null);
  });

  it("supports reporter token generation and deletion without exposing it in reads", async () => {
    const created = await post("/internal/v1/users", {
      name: "reporter@example.com",
      isActive: true,
      isReporter: true,
      reportMode: "ping",
    });
    const { id } = (await created.json()) as { id: string };
    assert.equal(users.find((user) => user.id === id)?.isAdmin, false);
    const tokenResponse = await post(
      `/internal/v1/users/${id}/reporter-token`,
      {},
    );
    assert.equal(tokenResponse.status, 201);
    const { token } = (await tokenResponse.json()) as { token: string };
    assert.match(token, /^[^.]+\.[^.]+\.[^.]+$/);
    const [encodedHeader, encodedPayload] = token.split(".");
    const header = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    assert.equal(header.alg, "RS256");
    assert.deepEqual(payload.roles, ["reporter"]);
    assert.equal(payload.report_mode, "ping");
    assert.equal(payload.preferred_username, "reporter@example.com");
    assert.equal(payload.exp, undefined);

    const readResponse = await get(`/internal/v1/users/${id}`, internalToken);
    const user = (await readResponse.json()) as Record<string, unknown>;
    assert.equal(user.hasApiKey, true);
    assert.equal("apiKey" in user, false);

    const deleteResponse = await fetch(
      `${baseUrl}/internal/v1/users/${id}/reporter-token`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${internalToken}` },
      },
    );
    assert.equal(deleteResponse.status, 200);
  });

  it("reports failure when a reporter token cannot be deleted", async () => {
    failApiKeySave = true;
    try {
      const response = await fetch(
        `${baseUrl}/internal/v1/users/${userId}/reporter-token`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${internalToken}` },
        },
      );
      assert.equal(response.status, 404);
    } finally {
      failApiKeySave = false;
    }
  });

  it("supports profile, lookup, update, and login-history contracts", async () => {
    const profile = await get(
      "/internal/v1/users/by-name/admin@example.com",
      internalToken,
    );
    assert.deepEqual(await profile.json(), {
      id: userId,
      name: "admin@example.com",
    });

    const lookup = await get(
      "/internal/v1/lookups/reporter_user",
      internalToken,
    );
    assert.deepEqual(await lookup.json(), [
      {
        value: users.find((user) => user.name === "reporter@example.com")?.id,
        text: "reporter@example.com",
      },
    ]);

    const update = await fetch(`${baseUrl}/internal/v1/users/${userId}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${internalToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "admin@example.com",
        isActive: true,
        isReporter: false,
        reportMode: null,
      }),
    });
    assert.equal(update.status, 200);

    const login = await post("/internal/v1/login-history", {
      userId,
      loginTime: "2026-12-19T10:00:00.000Z",
      ipAddress: "127.0.0.1",
    });
    assert.equal(login.status, 201);
    const history = await get(
      `/internal/v1/users/${userId}/login-history`,
      internalToken,
    );
    const [entry] = (await history.json()) as Array<Record<string, unknown>>;
    assert.equal(entry.userId, userId);
    assert.equal(entry.ipAddress, "127.0.0.1");
    assert.equal(entry.loginTime, "2026-12-19T10:00:00.000Z");
  });

  it("rejects malformed user IDs on login-history queries", async () => {
    const response = await get(
      "/internal/v1/users/not-an-object-id/login-history",
      internalToken,
    );
    assert.equal(response.status, 400);
  });
});
