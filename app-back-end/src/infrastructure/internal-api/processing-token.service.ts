import {
  APP_BACKEND_OIDC_CLIENT_ID,
  APP_BACKEND_PROCESSING_SCOPE,
  InternalApiError,
  PROCESSING_RESOURCE_URI,
} from "@svitlo-power/shared-typescript";
import type { AppConfiguration } from "../../config/app.config.js";

type TokenConfiguration = Pick<
  AppConfiguration,
  | "appBackendOidcEnabled"
  | "internalApiToken"
  | "identityApiUrl"
  | "identityAppBackendClientSecret"
  | "identityTokenTimeoutMs"
>;

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

function isTokenResponse(payload: unknown): payload is TokenResponse {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "access_token" in payload &&
    typeof payload.access_token === "string" &&
    payload.access_token.length > 0 &&
    "token_type" in payload &&
    typeof payload.token_type === "string" &&
    payload.token_type.toLowerCase() === "bearer" &&
    "expires_in" in payload &&
    typeof payload.expires_in === "number" &&
    Number.isFinite(payload.expires_in) &&
    payload.expires_in > 0
  );
}

export class ProcessingTokenError extends InternalApiError {
  constructor(message: string) {
    super(message, 503, "Identity token service unavailable");
    this.name = "ProcessingTokenError";
  }
}

export class ProcessingTokenService {
  private cachedToken: { value: string; refreshAt: number } | undefined;
  private acquisition: Promise<string> | undefined;

  constructor(
    private readonly config: TokenConfiguration,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly reportError?: (error: Error) => void,
  ) {}

  async getAccessToken(): Promise<string> {
    if (!this.config.appBackendOidcEnabled) {
      if (!this.config.internalApiToken) {
        throw new ProcessingTokenError("Internal API token is not configured");
      }
      return this.config.internalApiToken;
    }

    if (this.cachedToken && this.now() < this.cachedToken.refreshAt) {
      return this.cachedToken.value;
    }
    if (this.acquisition) return this.acquisition;

    const acquisition = this.acquireToken();
    this.acquisition = acquisition;
    try {
      return await acquisition;
    } catch (error) {
      this.reportError?.(
        error instanceof Error
          ? error
          : new Error("Identity token request failed"),
      );
      throw error;
    } finally {
      if (this.acquisition === acquisition) this.acquisition = undefined;
    }
  }

  private async acquireToken(): Promise<string> {
    const secret = this.config.identityAppBackendClientSecret;
    if (!secret) {
      throw new ProcessingTokenError(
        "Identity app-back-end client credentials are not configured",
      );
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.identityTokenTimeoutMs,
    );
    let response: Response;
    try {
      response = await this.fetcher(
        `${this.config.identityApiUrl.replace(/\/+$/, "")}/token`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${Buffer.from(
              `${encodeURIComponent(APP_BACKEND_OIDC_CLIENT_ID)}:${encodeURIComponent(secret)}`,
              "utf8",
            ).toString("base64")}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            grant_type: "client_credentials",
            resource: PROCESSING_RESOURCE_URI,
            scope: APP_BACKEND_PROCESSING_SCOPE,
          }),
          signal: controller.signal,
        },
      );
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ProcessingTokenError("Identity token request timed out");
      }
      throw new ProcessingTokenError(
        `Identity token request failed: ${error instanceof Error ? error.message : "unknown network error"}`,
      );
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      throw new ProcessingTokenError(
        `Identity token endpoint rejected client credentials (HTTP ${response.status})`,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ProcessingTokenError(
        "Identity token endpoint returned invalid JSON",
      );
    }
    if (!isTokenResponse(payload)) {
      throw new ProcessingTokenError(
        "Identity token endpoint returned an invalid token response",
      );
    }

    const lifetimeMs = payload.expires_in * 1000;
    this.cachedToken = {
      value: payload.access_token,
      refreshAt: this.now() + lifetimeMs - Math.min(30_000, lifetimeMs * 0.1),
    };
    return payload.access_token;
  }
}
