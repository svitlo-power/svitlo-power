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
 * Minimal interaction endpoints for `oidc-provider` Authorization Code + PKCE.
 *
 * Replaces `devInteractions` so production never ships panva's debug UI while
 * keeping browser-based admin logins working cleanly.
 */
@Controller("interaction")
export class InteractionController {
  private readonly basePath: string;

  constructor(
    private readonly oidc: OidcService,
    private readonly users: UsersRepository,
    private readonly loginHistory: LoginHistoryRepository,
    @Inject(identityConfig.KEY)
    config: ConfigType<typeof identityConfig>,
  ) {
    this.basePath = config.proxyPath;
  }

  @Get(":uid")
  async renderInteraction(@Req() req: Request, @Res() res: Response) {
    const details = await this.oidc.provider.interactionDetails(req, res);
    const { uid, prompt } = details;

    if (prompt.name === "login") {
      res.type("html").send(renderLoginHtml(uid, this.basePath));
      return;
    }

    if (prompt.name === "consent") {
      res.type("html").send(renderConsentHtml(uid, this.basePath));
      return;
    }

    res.status(400).json({ error: `Unsupported prompt: ${prompt.name}` });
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
      user.isReporter ||
      !user.password ||
      !(await verifyPassword(password, user.password))
    ) {
      res
        .status(401)
        .type("html")
        .send(renderLoginHtml(details.uid, this.basePath, true));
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

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function interactionBase(basePath: string, uid: string): string {
  return `${basePath}/interaction/${escapeHtml(uid)}`;
}

function renderLoginHtml(
  uid: string,
  basePath: string,
  invalid = false,
): string {
  const errorBlock = invalid
    ? `<p style="color:#c0392b">Invalid username or password.</p>`
    : "";
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Sign in — Svitlo Power</title></head>
  <body style="font-family:sans-serif;max-width:360px;margin:4rem auto;padding:1rem;">
    <h1>Sign in</h1>
    ${errorBlock}
    <form method="post" action="${interactionBase(basePath, uid)}/login">
      <label>Username<br><input name="username" required autocomplete="username" style="width:100%;padding:.5rem;margin:.25rem 0 1rem;"></label><br>
      <label>Password<br><input name="password" type="password" required autocomplete="current-password" style="width:100%;padding:.5rem;margin:.25rem 0 1rem;"></label><br>
      <button type="submit" style="padding:.5rem 1rem;">Sign in</button>
    </form>
  </body>
</html>`;
}

function renderConsentHtml(uid: string, basePath: string): string {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Authorize — Svitlo Power</title></head>
  <body style="font-family:sans-serif;max-width:360px;margin:4rem auto;padding:1rem;">
    <h1>Authorize</h1>
    <form method="post" action="${interactionBase(basePath, uid)}/confirm">
      <button type="submit" style="padding:.5rem 1rem;">Continue</button>
      <a href="${interactionBase(basePath, uid)}/abort" style="margin-left:1rem;">Cancel</a>
    </form>
  </body>
</html>`;
}
