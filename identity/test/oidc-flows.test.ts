import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createLocalJWKSet, jwtVerify } from "jose";
import type { AdapterPayload } from "oidc-provider";
import {
  identityConfig,
  type IdentityConfiguration,
} from "../src/config/identity.config.js";
import {
  APP_BACKEND_OIDC_CLIENT_ID,
  APP_BACKEND_PROCESSING_SCOPE,
} from "@svitlo-power/shared-typescript";
import { LoginHistoryRepository } from "../src/database/repositories/login-history.repository.js";
import {
  UsersRepository,
  type IdentityUserRecord,
} from "../src/database/repositories/users.repository.js";
import { mountOidcMiddleware } from "../src/oidc/mount-oidc.js";
import { MetricsModule } from "../src/metrics/metrics.module.js";
import {
  ACCESS_TOKEN_TYPE,
  PROCESSING_RESOURCE_URI,
  TOKEN_EXCHANGE_GRANT_TYPE,
} from "../src/oidc/clients.js";
import { InteractionController } from "../src/oidc/interaction.controller.js";
import type { OidcPayloadStore } from "../src/oidc/mongo-oidc.adapter.js";
import { OIDC_PAYLOAD_STORE, OidcService } from "../src/oidc/oidc.service.js";

function createInMemoryStore(): OidcPayloadStore {
  const rows = new Map<
    string,
    {
      model: string;
      id: string;
      payload: AdapterPayload;
      grantId: string | null;
      userCode: string | null;
      uid: string | null;
      expiresAt: Date | null;
    }
  >();
  const key = (model: string, id: string) => `${model}:${id}`;
  const unwrap = (row?: {
    payload: AdapterPayload;
    expiresAt: Date | null;
  }) => {
    if (!row) return undefined;
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now())
      return undefined;
    return structuredClone(row.payload);
  };

  return {
    async upsert(model, id, payload, expiresAt) {
      rows.set(key(model, id), {
        model,
        id,
        payload: structuredClone(payload),
        grantId: typeof payload.grantId === "string" ? payload.grantId : null,
        userCode:
          typeof payload.userCode === "string" ? payload.userCode : null,
        uid: typeof payload.uid === "string" ? payload.uid : null,
        expiresAt,
      });
    },
    async find(model, id) {
      return unwrap(rows.get(key(model, id)));
    },
    async findByUserCode(model, userCode) {
      for (const row of rows.values()) {
        if (row.model === model && row.userCode === userCode)
          return unwrap(row);
      }
      return undefined;
    },
    async findByUid(model, uid) {
      for (const row of rows.values()) {
        if (row.model === model && row.uid === uid) return unwrap(row);
      }
      return undefined;
    },
    async consume(model, id) {
      const row = rows.get(key(model, id));
      if (row) row.payload.consumed = Math.floor(Date.now() / 1000);
    },
    async destroy(model, id) {
      rows.delete(key(model, id));
    },
    async revokeByGrantId(grantId) {
      for (const [k, row] of rows.entries()) {
        if (row.grantId === grantId) rows.delete(k);
      }
    },
  };
}

function basicAuth(clientId: string, secret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`;
}

function pkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

class CookieJar {
  private readonly cookies = new Map<string, string>();

  store(res: Response): void {
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const raw of setCookies) {
      const pair = raw.split(";")[0];
      const idx = pair.indexOf("=");
      if (idx > 0) {
        this.cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
      }
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

describe("OIDC integration flows (Discovery, JWKS, PKCE, Client Credentials, Token Exchange)", () => {
  let app: NestExpressApplication;
  let baseUrl: string;
  let testUser: IdentityUserRecord;
  const userPassword = "admin-password-123";
  let config: IdentityConfiguration;
  const loginEvents: Array<{ userId: string; ip: string | null }> = [];
  let userAccessToken = "";
  let userIdToken = "";

  before(async () => {
    const pwHash = await bcrypt.hash(userPassword, 12);
    testUser = {
      id: "507f1f77bcf86cd799439011",
      sub: "11111111-2222-3333-4444-555555555555",
      name: "admin@example.com",
      password: pwHash,
      isActive: true,
      isReporter: false,
      isAdmin: false,
      apiKey: null,
      reportMode: null,
      lastLoginAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const fakeUsersRepo = {
      findBySub: async (sub: string) =>
        sub === testUser.sub ? testUser : null,
      findActiveByName: async (name: string) =>
        name === testUser.name ? testUser : null,
      recordLogin: async (userId: string) => {
        if (userId === testUser.id) testUser.lastLoginAt = new Date();
      },
      updatePasswordHash: async (userId: string, password: string) => {
        if (userId === testUser.id) testUser.password = password;
      },
    };
    const fakeLoginHistoryRepo = {
      recordLogin: async (userId: string, ip: string | null) => {
        loginEvents.push({ userId, ip });
        return "lh-1";
      },
    };

    config = {
      ...identityConfig(),
      issuer: "http://127.0.0.1:0",
      adminUiRedirectUris: ["http://localhost:5006/callback"],
      adminUiPostLogoutRedirectUris: ["http://localhost:5006/"],
      adminBffRedirectUris: ["http://localhost:5006/api/auth/oidc/callback"],
      adminBffPostLogoutRedirectUris: ["http://localhost:5006/"],
      adminBffClientSecret: "bff-test-secret",
      processingClientSecret: "processing-test-secret",
      appBffClientSecret: "app-backend-test-secret",
      processingAudience: "processing",
      cookieKeys: ["test-cookie-key-1"],
      accessTokenTtlSeconds: 300,
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [identityConfig],
        }),
        MetricsModule,
      ],
      controllers: [InteractionController],
      providers: [
        { provide: identityConfig.KEY, useValue: config },
        { provide: OIDC_PAYLOAD_STORE, useValue: createInMemoryStore() },
        { provide: UsersRepository, useValue: fakeUsersRepo },
        { provide: LoginHistoryRepository, useValue: fakeLoginHistoryRepo },
        OidcService,
      ],
    })
      .overrideProvider(identityConfig.KEY)
      .useValue(config)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    const oidc = app.get(OidcService);
    await oidc.initialize();
    mountOidcMiddleware(app, oidc);
    await app.init();
    await app.listen(0, "127.0.0.1");
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await app.close();
  });

  it("exposes valid OIDC discovery metadata at /.well-known/openid-configuration", async () => {
    const res = await fetch(`${baseUrl}/.well-known/openid-configuration`);
    assert.equal(res.status, 200);
    const meta = (await res.json()) as Record<string, any>;
    assert.equal(meta.issuer, config.issuer);
    assert.ok(String(meta.jwks_uri).endsWith("/.well-known/jwks.json"));
    assert.ok(Array.isArray(meta.grant_types_supported));
    assert.ok(meta.grant_types_supported.includes("authorization_code"));
    assert.ok(meta.grant_types_supported.includes("client_credentials"));
    assert.ok(meta.grant_types_supported.includes(TOKEN_EXCHANGE_GRANT_TYPE));
    assert.ok(meta.code_challenge_methods_supported.includes("S256"));
  });

  it("exposes public-only JWKS at /.well-known/jwks.json", async () => {
    const res = await fetch(`${baseUrl}/.well-known/jwks.json`);
    assert.equal(res.status, 200);
    const jwks = (await res.json()) as { keys: Array<Record<string, unknown>> };
    assert.equal(jwks.keys.length, 1);
    assert.equal(jwks.keys[0].kty, "RSA");
    assert.equal(jwks.keys[0].d, undefined);
    assert.equal(jwks.keys[0].p, undefined);
    assert.equal(jwks.keys[0].q, undefined);
  });

  it("issues verifiable JWT via Client Credentials flow for processing", async () => {
    const res = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth("processing", "processing-test-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        resource: PROCESSING_RESOURCE_URI,
        scope: "domain:read domain:write",
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(body.token_type, "Bearer");
    assert.ok(body.access_token);

    const jwksRes = await fetch(`${baseUrl}/.well-known/jwks.json`);
    const jwks = createLocalJWKSet((await jwksRes.json()) as any);
    const { payload } = await jwtVerify(body.access_token, jwks, {
      issuer: config.issuer,
      audience: "processing",
    });
    assert.equal(payload.client_id, "processing");
  });

  it("issues a Processing-audience token only to the scoped app-back-end client", async () => {
    const res = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth(
          APP_BACKEND_OIDC_CLIENT_ID,
          "app-backend-test-secret",
        ),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        resource: PROCESSING_RESOURCE_URI,
        scope: APP_BACKEND_PROCESSING_SCOPE,
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, any>;

    const jwksRes = await fetch(`${baseUrl}/.well-known/jwks.json`);
    const jwks = createLocalJWKSet((await jwksRes.json()) as any);
    const { payload } = await jwtVerify(body.access_token, jwks, {
      issuer: config.issuer,
      audience: "processing",
    });
    assert.equal(payload.client_id, APP_BACKEND_OIDC_CLIENT_ID);
    assert.equal(payload.scope, APP_BACKEND_PROCESSING_SCOPE);
  });

  it("rejects invalid app-back-end credentials, grants, and scopes", async () => {
    const wrongSecret = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth(APP_BACKEND_OIDC_CLIENT_ID, "wrong-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        resource: PROCESSING_RESOURCE_URI,
        scope: APP_BACKEND_PROCESSING_SCOPE,
      }),
    });
    assert.equal(wrongSecret.ok, false);

    const wrongScope = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth(
          APP_BACKEND_OIDC_CLIENT_ID,
          "app-backend-test-secret",
        ),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        resource: PROCESSING_RESOURCE_URI,
        scope: "domain:write",
      }),
    });
    assert.equal(wrongScope.ok, false);

    const wrongClient = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth("processing", "processing-test-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        resource: PROCESSING_RESOURCE_URI,
        scope: APP_BACKEND_PROCESSING_SCOPE,
      }),
    });
    assert.equal(wrongClient.ok, false);

    const wrongGrant = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth(
          APP_BACKEND_OIDC_CLIENT_ID,
          "app-backend-test-secret",
        ),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: "not-an-authorized-grant",
      }),
    });
    assert.equal(wrongGrant.ok, false);
  });

  it("rejects Authorization Code request without PKCE", async () => {
    const res = await fetch(
      `${baseUrl}/auth?client_id=admin-ui&redirect_uri=${encodeURIComponent(
        "http://localhost:5006/callback",
      )}&response_type=code&scope=openid`,
      { redirect: "manual" },
    );
    const location = res.headers.get("location") ?? "";
    assert.match(location, /error=invalid_request/);
  });

  it("completes Authorization Code + PKCE flow end-to-end and rejects wrong code_verifier", async () => {
    const jar = new CookieJar();
    const { verifier, challenge } = pkcePair();
    const redirectUri = "http://localhost:5006/callback";

    // Step 1: /auth -> redirect to /interaction/:uid
    const authRes = await fetch(
      `${baseUrl}/auth?client_id=admin-ui&redirect_uri=${encodeURIComponent(
        redirectUri,
      )}&response_type=code&scope=${encodeURIComponent(
        "openid profile offline_access",
      )}&code_challenge=${challenge}&code_challenge_method=S256`,
      { redirect: "manual" },
    );
    jar.store(authRes);
    assert.equal(authRes.status, 303);
    const interactionPath = authRes.headers.get("location")!;
    assert.match(interactionPath, /^\/interaction\//);

    // Step 2: GET login form
    const formRes = await fetch(`${baseUrl}${interactionPath}`, {
      headers: { Cookie: jar.header() },
    });
    jar.store(formRes);
    assert.equal(formRes.status, 200);
    assert.match(await formRes.text(), /Sign in/);

    // Step 3: POST login credentials
    let nextRes = await fetch(`${baseUrl}${interactionPath}/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: jar.header(),
      },
      body: new URLSearchParams({
        username: testUser.name,
        password: userPassword,
      }),
      redirect: "manual",
    });
    jar.store(nextRes);
    assert.equal(nextRes.status, 303);
    assert.equal(loginEvents.length, 1);
    assert.equal(loginEvents[0].userId, testUser.id);
    assert.ok(testUser.password?.startsWith("$argon2id$"));

    // Follow internal redirects (resume /auth, optional consent prompt) until callback URL
    let callbackLocation = "";
    for (let i = 0; i < 6; i++) {
      const loc = nextRes.headers.get("location") ?? "";
      if (loc.startsWith(redirectUri)) {
        callbackLocation = loc;
        break;
      }
      const url = loc.startsWith("http") ? loc : `${baseUrl}${loc}`;
      if (loc.startsWith("/interaction/")) {
        // Consent prompt: submit confirm
        nextRes = await fetch(`${url}/confirm`, {
          method: "POST",
          headers: { Cookie: jar.header() },
          redirect: "manual",
        });
      } else {
        nextRes = await fetch(url, {
          headers: { Cookie: jar.header() },
          redirect: "manual",
        });
      }
      jar.store(nextRes);
    }

    assert.ok(
      callbackLocation.startsWith(redirectUri),
      "Expected callback redirect",
    );
    const code = new URL(callbackLocation).searchParams.get("code")!;
    assert.ok(code, "Expected authorization code");

    // Step 4: Wrong code_verifier must fail
    const badTokenRes = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "admin-ui",
        code,
        redirect_uri: redirectUri,
        code_verifier: "wrong-verifier-value-that-is-definitely-invalid",
      }),
    });
    assert.equal(badTokenRes.status, 400);

    // Note: oidc-provider consumes/revokes the code on failed PKCE attempt;
    // start a fresh /auth?prompt=none reusing session cookie to get a new code.
    const authRes2 = await fetch(
      `${baseUrl}/auth?client_id=admin-ui&redirect_uri=${encodeURIComponent(
        redirectUri,
      )}&response_type=code&scope=${encodeURIComponent(
        "openid profile offline_access",
      )}&code_challenge=${challenge}&code_challenge_method=S256`,
      { headers: { Cookie: jar.header() }, redirect: "manual" },
    );
    const code2 = new URL(authRes2.headers.get("location")!).searchParams.get(
      "code",
    )!;
    assert.ok(code2);

    // Step 5: Valid code_verifier succeeds
    const tokenRes = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "admin-ui",
        code: code2,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokens = (await tokenRes.json()) as Record<string, any>;
    assert.ok(tokens.access_token);
    assert.ok(tokens.id_token);
    userAccessToken = tokens.access_token;
    userIdToken = tokens.id_token;

    const jwksRes = await fetch(`${baseUrl}/.well-known/jwks.json`);
    const jwks = createLocalJWKSet((await jwksRes.json()) as any);
    const { payload: idClaims } = await jwtVerify(tokens.id_token, jwks, {
      issuer: config.issuer,
      audience: "admin-ui",
    });
    assert.equal(idClaims.sub, testUser.sub);
    assert.equal(idClaims.is_admin, true);
  });

  it("rejects reporter accounts at the OIDC login boundary", async () => {
    const jar = new CookieJar();
    const redirectUri = "http://localhost:5006/callback";
    const { challenge } = pkcePair();
    const priorLoginCount = loginEvents.length;
    testUser.isReporter = true;

    try {
      const authRes = await fetch(
        `${baseUrl}/auth?client_id=admin-ui&redirect_uri=${encodeURIComponent(
          redirectUri,
        )}&response_type=code&scope=openid&code_challenge=${challenge}&code_challenge_method=S256`,
        { redirect: "manual" },
      );
      jar.store(authRes);
      assert.equal(authRes.status, 303);
      const interactionPath = authRes.headers.get("location")!;
      const formRes = await fetch(`${baseUrl}${interactionPath}`, {
        headers: { Cookie: jar.header() },
      });
      jar.store(formRes);
      assert.equal(formRes.status, 200);

      const loginRes = await fetch(`${baseUrl}${interactionPath}/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: jar.header(),
        },
        body: new URLSearchParams({
          username: testUser.name,
          password: userPassword,
        }),
        redirect: "manual",
      });
      assert.equal(loginRes.status, 401);
      assert.equal(loginEvents.length, priorLoginCount);
    } finally {
      testUser.isReporter = false;
    }
  });

  it("exchanges user access token for processing-audience JWT via RFC 8693", async () => {
    assert.ok(userAccessToken, "Expected user access token from PKCE flow");
    const res = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth("admin-bff", "bff-test-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
        subject_token: userAccessToken,
        subject_token_type: ACCESS_TOKEN_TYPE,
        requested_token_type: ACCESS_TOKEN_TYPE,
        audience: "processing",
        scope: "domain:read domain:write",
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(body.token_type, "Bearer");
    assert.equal(body.issued_token_type, ACCESS_TOKEN_TYPE);
    assert.equal(body.expires_in, 300);

    const jwksRes = await fetch(`${baseUrl}/.well-known/jwks.json`);
    const jwks = createLocalJWKSet((await jwksRes.json()) as any);
    const { payload } = await jwtVerify(body.access_token, jwks, {
      issuer: config.issuer,
      audience: "processing",
    });
    assert.equal(payload.sub, testUser.sub);
    assert.equal(payload.scope, "domain:read domain:write");
    assert.equal(payload.client_id, "admin-bff");
  });

  it("rejects invalid subject_token, wrong audience, and unauthorized client on token exchange", async () => {
    const badSubject = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth("admin-bff", "bff-test-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
        subject_token: "not-a-valid-token",
        subject_token_type: ACCESS_TOKEN_TYPE,
        audience: "processing",
      }),
    });
    assert.equal(badSubject.status, 400);

    const idTokenAsSubject = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth("admin-bff", "bff-test-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
        subject_token: userIdToken,
        subject_token_type: ACCESS_TOKEN_TYPE,
        audience: "processing",
      }),
    });
    assert.equal(idTokenAsSubject.status, 400);

    const badAudience = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth("admin-bff", "bff-test-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
        subject_token: userAccessToken,
        subject_token_type: ACCESS_TOKEN_TYPE,
        audience: "wrong-audience",
      }),
    });
    assert.equal(badAudience.status, 400);

    const badClient = await fetch(`${baseUrl}/token`, {
      method: "POST",
      headers: {
        Authorization: basicAuth("processing", "processing-test-secret"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
        subject_token: userAccessToken,
        subject_token_type: ACCESS_TOKEN_TYPE,
        audience: "processing",
      }),
    });
    assert.equal(badClient.status, 400);

    testUser.isActive = false;
    try {
      const inactiveUser = await fetch(`${baseUrl}/token`, {
        method: "POST",
        headers: {
          Authorization: basicAuth("admin-bff", "bff-test-secret"),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
          subject_token: userAccessToken,
          subject_token_type: ACCESS_TOKEN_TYPE,
          audience: "processing",
        }),
      });
      assert.equal(inactiveUser.status, 400);
    } finally {
      testUser.isActive = true;
    }
  });
});
