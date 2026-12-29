import { Inject, Injectable, OnModuleInit } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { APP_BACKEND_PROCESSING_SCOPE } from "@svitlo-power/shared-typescript";
import type { IncomingMessage, ServerResponse } from "node:http";
import Provider, {
  interactionPolicy,
  type Account,
  type Configuration,
} from "oidc-provider";
import type { JWK } from "jose";
import { identityConfig } from "../config/identity.config.js";
import { UsersRepository } from "../database/repositories/users.repository.js";
import { MetricsService } from "../metrics/metrics.service.js";
import { buildClients, PROCESSING_RESOURCE_URI } from "./clients.js";
import { IdentitySigningService } from "./identity-signing.service.js";
import {
  createMongoOidcAdapter,
  type OidcPayloadStore,
} from "./mongo-oidc.adapter.js";
import { registerTokenExchangeGrant } from "./token-exchange.grant.js";

export const OIDC_PAYLOAD_STORE = Symbol("OIDC_PAYLOAD_STORE");

/**
 * Owns and configures the `oidc-provider` (panva) instance.
 */
@Injectable()
export class OidcService implements OnModuleInit {
  private providerInstance!: Provider;
  private publicJwks: { keys: JWK[] } = { keys: [] };

  constructor(
    @Inject(identityConfig.KEY)
    private readonly config: ConfigType<typeof identityConfig>,
    @Inject(OIDC_PAYLOAD_STORE)
    private readonly payloadStore: OidcPayloadStore,
    private readonly users: UsersRepository,
    private readonly metrics: MetricsService,
    private readonly signing: IdentitySigningService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.initialize();
  }

  async initialize(): Promise<Provider> {
    if (this.providerInstance) return this.providerInstance;

    const jwks = await this.signing.getJwks();
    // Cache public-only subset for local JWT subject_token verification.
    this.publicJwks = {
      keys: jwks.keys.map((key) => {
        const { kty, n, e, kid, use, alg, crv, x, y } = key as Record<
          string,
          unknown
        >;
        return Object.fromEntries(
          Object.entries({ kty, n, e, kid, use, alg, crv, x, y }).filter(
            ([, v]) => v !== undefined,
          ),
        ) as JWK;
      }),
    };

    const adapter = createMongoOidcAdapter(this.payloadStore);
    const config = this.config;
    const usersRepo = this.users;
    // The Admin UI handles login only; first-party admin consent is implicit.
    const policy = interactionPolicy.base();
    policy.remove("consent");

    const oidcConfiguration: Configuration = {
      adapter,
      jwks,
      clients: buildClients(config),
      cookies: {
        keys: config.cookieKeys,
      },
      routes: {
        jwks: "/.well-known/jwks.json",
      },
      pkce: {
        required: () => true,
      },
      claims: {
        openid: ["sub"],
        profile: [
          "name",
          "preferred_username",
          "is_admin",
          "is_reporter",
          "roles",
          "report_mode",
        ],
        email: ["email", "email_verified"],
      },
      scopes: [
        "openid",
        "profile",
        "email",
        "offline_access",
        "domain:read",
        "domain:write",
        APP_BACKEND_PROCESSING_SCOPE,
      ],
      extraTokenClaims: async (_ctx, token) => {
        const accountId = "accountId" in token ? token.accountId : undefined;
        if (!accountId) return undefined;
        const user = await usersRepo.findBySub(accountId);
        if (!user) return undefined;
        return {
          preferred_username: user.name,
          name: user.name,
          roles: user.roles,
          ...(user.reportMode ? { report_mode: user.reportMode } : {}),
        };
      },
      ttl: {
        AccessToken: config.accessTokenTtlSeconds,
        ClientCredentials: config.accessTokenTtlSeconds,
        IdToken: config.idTokenTtlSeconds,
        RefreshToken: config.refreshTokenTtlSeconds,
        AuthorizationCode: 600,
        Grant: 1209600,
        Interaction: 3600,
        Session: 1209600,
      },
      features: {
        devInteractions: { enabled: false },
        clientCredentials: { enabled: true },
        introspection: { enabled: true },
        revocation: { enabled: true },
        rpInitiatedLogout: { enabled: true },
        resourceIndicators: {
          enabled: true,
          defaultResource: () => PROCESSING_RESOURCE_URI,
          useGrantedResource: () => true,
          getResourceServerInfo: (_ctx, resourceIndicator) => {
            if (resourceIndicator !== PROCESSING_RESOURCE_URI) {
              throw new Error(`Unknown resource server: ${resourceIndicator}`);
            }
            return {
              scope: `domain:read domain:write openid profile email ${APP_BACKEND_PROCESSING_SCOPE}`,
              audience: config.processingAudience,
              accessTokenTTL: config.accessTokenTtlSeconds,
              accessTokenFormat: "jwt",
              jwt: {
                sign: { alg: "RS256" },
              },
            };
          },
        },
      },
      interactions: {
        policy,
        url: (_ctx, interaction) => `/interaction/${interaction.uid}`,
      },
      issueRefreshToken: async (_ctx, client) =>
        client.clientId === "admin-bff",
      loadExistingGrant: async (ctx) => {
        const client = ctx.oidc.client;
        const accountId =
          ctx.oidc.session?.accountId ?? ctx.oidc.result?.login?.accountId;
        if (!client || !accountId || client.clientId !== "admin-bff") {
          return undefined;
        }
        const existingGrantId = ctx.oidc.result?.consent?.grantId;
        if (existingGrantId) {
          const existing = await ctx.oidc.provider.Grant.find(existingGrantId);
          if (existing) return existing;
        }
        const grant = new ctx.oidc.provider.Grant({
          accountId,
          clientId: client.clientId,
        });
        grant.addOIDCScope("openid profile email offline_access");
        grant.addResourceScope(
          PROCESSING_RESOURCE_URI,
          "domain:read domain:write",
        );
        await grant.save();
        return grant;
      },
      findAccount: async (_ctx, sub: string): Promise<Account | undefined> => {
        const user = await usersRepo.findBySub(sub);
        if (!user || !user.isActive) return undefined;
        return {
          accountId: user.sub,
          async claims() {
            return {
              sub: user.sub,
              name: user.name,
              preferred_username: user.name,
              is_admin: user.roles.includes("admin"),
              is_reporter: user.roles.includes("reporter"),
              roles: user.roles,
              ...(user.reportMode ? { report_mode: user.reportMode } : {}),
            };
          },
        };
      },
    };

    const provider = new Provider(config.issuer, oidcConfiguration);
    provider.proxy = true;

    registerTokenExchangeGrant(provider, {
      config,
      metrics: this.metrics,
      getPublicJwks: async () => this.publicJwks,
      isAccountActive: async (accountId) =>
        Boolean((await usersRepo.findBySub(accountId))?.isActive),
    });

    this.providerInstance = provider;
    return provider;
  }

  get provider(): Provider {
    return this.providerInstance;
  }

  callback(): (req: IncomingMessage, res: ServerResponse) => void {
    return this.providerInstance.callback();
  }
}
