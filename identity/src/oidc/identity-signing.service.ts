import { Inject, Injectable } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import { importJWK, SignJWT, type JWK } from "jose";
import { identityConfig } from "../config/identity.config.js";
import { loadJwks } from "./jwks.js";

/**
 * Owns the Identity signing keypair used by both `oidc-provider` and the
 * long-lived reporter tokens minted by the internal user API.
 */
@Injectable()
export class IdentitySigningService {
  private jwksPromise?: Promise<Awaited<ReturnType<typeof loadJwks>>>;

  constructor(
    @Inject(identityConfig.KEY)
    private readonly config: ConfigType<typeof identityConfig>,
  ) {}

  getJwks(): Promise<Awaited<ReturnType<typeof loadJwks>>> {
    if (!this.jwksPromise) {
      this.jwksPromise = loadJwks(
        this.config.jwksJson,
        this.config.isProduction,
      );
    }
    return this.jwksPromise;
  }

  async signReporterToken(claims: {
    userId: string;
    userName: string;
    roles: string[];
    reportMode: "ping" | "event" | null;
  }): Promise<string> {
    const jwks = await this.getJwks();
    const signingKey = jwks.keys.find(
      (key) =>
        key.kty === "RSA" &&
        ("d" in key ? Boolean(key.d) : false) &&
        (!key.alg || key.alg === "RS256"),
    );
    if (!signingKey || !("d" in signingKey)) {
      throw new Error("Identity JWKS does not contain an RS256 signing key");
    }

    const key = await importJWK(signingKey as JWK, "RS256");
    const payload: Record<string, unknown> = {
      iss: this.config.issuer,
      aud: this.config.processingAudience,
      sub: claims.userId,
      iat: Math.floor(Date.now() / 1000),
      preferred_username: claims.userName,
      name: claims.userName,
      roles: claims.roles,
    };
    if (claims.reportMode) {
      payload.report_mode = claims.reportMode;
    }

    return new SignJWT(payload)
      .setProtectedHeader({
        alg: "RS256",
        typ: "at+jwt",
        ...(signingKey.kid ? { kid: signingKey.kid } : {}),
      })
      .sign(key);
  }
}
