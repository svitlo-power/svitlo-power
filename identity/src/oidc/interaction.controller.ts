import { Controller, Get, Inject, Post, Req, Res } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import type { Request, Response } from "express";
import { identityConfig } from "../config/identity.config.js";
import { LoginHistoryRepository } from "../database/repositories/login-history.repository.js";
import { UsersRepository } from "../database/repositories/users.repository.js";
import { OidcService } from "./oidc.service.js";
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from "./password.js";

/**
 * Interaction endpoints for `oidc-provider` Authorization Code + PKCE.
 *
 * Identity owns no login UI: the Admin UI renders the form, submits it through
 * the BFF, and this controller only validates credentials and completes the
 * provider interaction.
 */
@Controller("interaction")
export class InteractionController {
  private readonly adminUiBaseUrl: string;

  constructor(
    private readonly oidc: OidcService,
    private readonly users: UsersRepository,
    private readonly loginHistory: LoginHistoryRepository,
    @Inject(identityConfig.KEY)
    config: ConfigType<typeof identityConfig>,
  ) {
    this.adminUiBaseUrl = config.issuer.replace(/\/+$/, "");
  }

  @Post(":uid/login")
  async submitLogin(@Req() req: Request, @Res() res: Response) {
    const details = await this.oidc.provider.interactionDetails(req, res);
    if (details.prompt.name !== "login") {
      res.status(400).json({ error: "Expected login prompt" });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const username =
      typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";

    const user = username ? await this.users.findActiveByName(username) : null;
    if (
      !user ||
      !user.roles.includes("admin") ||
      !user.password ||
      !(await verifyPassword(password, user.password))
    ) {
      const params = new URLSearchParams({
        oidcInteraction: details.uid,
        oidcError: "invalid_credentials",
      });
      res.redirect(303, `${this.adminUiBaseUrl}/login?${params.toString()}`);
      return;
    }

    if (needsPasswordRehash(user.password)) {
      await this.users.updatePasswordHash(
        user.id,
        await hashPassword(password),
      );
    }

    await this.users.recordLogin(user.id);
    const ip =
      (req.headers["x-forwarded-for"] as string | undefined)
        ?.split(",")[0]
        ?.trim() ??
      req.socket.remoteAddress ??
      null;
    await this.loginHistory.recordLogin(user.id, ip);

    await this.oidc.provider.interactionFinished(
      req,
      res,
      { login: { accountId: user.sub } },
      { mergeWithLastSubmission: false },
    );
  }

  @Post(":uid/confirm")
  async confirmConsent(@Req() req: Request, @Res() res: Response) {
    const details = await this.oidc.provider.interactionDetails(req, res);
    const { prompt, params, session } = details;
    let { grantId } = details;

    const grant = grantId
      ? await this.oidc.provider.Grant.find(grantId)
      : new this.oidc.provider.Grant({
          accountId: session?.accountId,
          clientId: params.client_id as string,
        });

    if (!grant) {
      res.status(400).json({ error: "Grant not found" });
      return;
    }

    if (Array.isArray(prompt.details.missingOIDCScope)) {
      grant.addOIDCScope(prompt.details.missingOIDCScope.join(" "));
    }
    if (
      prompt.details.missingResourceScopes &&
      typeof prompt.details.missingResourceScopes === "object"
    ) {
      for (const [indicator, scopes] of Object.entries(
        prompt.details.missingResourceScopes as Record<string, string[]>,
      )) {
        grant.addResourceScope(indicator, scopes.join(" "));
      }
    }

    grantId = await grant.save();
    const consent = grantId ? { grantId } : {};

    await this.oidc.provider.interactionFinished(
      req,
      res,
      { consent },
      { mergeWithLastSubmission: true },
    );
  }

  @Get(":uid/abort")
  async abort(@Req() req: Request, @Res() res: Response) {
    await this.oidc.provider.interactionFinished(
      req,
      res,
      {
        error: "access_denied",
        error_description: "End-User aborted interaction",
      },
      { mergeWithLastSubmission: false },
    );
  }
}
