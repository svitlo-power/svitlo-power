import { createHash } from "node:crypto";
import type { DeyeStationData, DeyeStationList } from "./models.js";

/**
 * Framework-agnostic Deye API client, ported from
 * `shared/python/shared/services/deye_api/client.py`.
 *
 * The token endpoint hashes the password with SHA-256 and posts `appSecret`,
 * `email`, `companyId` ("0"), and the hash. Every authenticated request sends
 * `Authorization: Bearer <token>`, and a 401 or a token-related `msg` triggers
 * one token refresh and retry.
 */
export interface DeyeCredentials {
  baseUrl: string;
  appId: string;
  appSecret: string;
  email: string;
  password: string;
}

export interface DeyeClient {
  init(): Promise<void>;
  shutdown(): Promise<void>;
  refreshToken(): Promise<void>;
  request(
    method: string,
    endpoint: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  getStationList(page?: number, size?: number): Promise<DeyeStationList | null>;
  getStationData(stationId: number): Promise<DeyeStationData | null>;
}

/**
 * HTTP request options for {@link BaseDeyeClient}.
 */
export interface DeyeClientOptions {
  /** Custom HTTP(S) agent (for example to disable TLS verification). */
  agent?: unknown;
  /**
   * Optional hard timeout for every HTTP call (token and data requests),
   * in milliseconds. When unset, fetches are not aborted by the client.
   */
  timeoutMs?: number;
}

export class BaseDeyeClient implements DeyeClient {
  private readonly creds: DeyeCredentials;
  private readonly options: DeyeClientOptions;
  private _token: string | null = null;

  constructor(creds: DeyeCredentials, options: DeyeClientOptions = {}) {
    this.creds = creds;
    this.options = options;
  }

  async init(): Promise<void> {
    this._token = await this._getToken();
  }

  async shutdown(): Promise<void> {
    this._token = null;
  }

  async refreshToken(): Promise<void> {
    this._token = await this._getToken();
  }

  private _setAuthorizationToken(
    headers: Record<string, string>,
    token: string,
  ): void {
    headers["Authorization"] = `Bearer ${token ?? ""}`;
  }

  /**
   * Builds the per-request abort signal. A fresh signal is needed per call:
   * an `AbortSignal.timeout` is single-use and would already be aborted on the
   * retry/replaced-token attempt.
   */
  private _timeoutSignal(): AbortSignal | undefined {
    const timeoutMs = this.options.timeoutMs;
    return typeof timeoutMs === "number" && timeoutMs > 0
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  }

  private async _getToken(): Promise<string | null> {
    const url = `${this.creds.baseUrl}/account/token?appId=${this.creds.appId}`;
    const passwordHash = createHash("sha256")
      .update(this.creds.password, "utf8")
      .digest("hex");
    const payload = {
      appSecret: this.creds.appSecret,
      email: this.creds.email,
      companyId: "0",
      password: passwordHash,
    };

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: this._timeoutSignal(),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as Record<string, unknown>;
      return (data.accessToken as string) ?? null;
    } catch (error) {
      console.error(`Failed to get token: ${error}`);
      return null;
    }
  }

  async request(
    method: string,
    endpoint: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    if (!this._token) {
      await this.refreshToken();
    }

    const url = `${this.creds.baseUrl}${endpoint}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    this._setAuthorizationToken(headers, this._token ?? "");

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(url, {
          method,
          headers,
          body: JSON.stringify(payload),
          signal: this._timeoutSignal(),
        });

        if (response.status === 401 && attempt === 0) {
          await this.refreshToken();
          this._setAuthorizationToken(headers, this._token ?? "");
          continue;
        }

        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as Record<string, unknown>;

        if (
          !data.success &&
          /token/i.test(String(data.msg ?? "")) &&
          attempt === 0
        ) {
          await this.refreshToken();
          this._setAuthorizationToken(headers, this._token ?? "");
          continue;
        }
        return data;
      } catch {
        return null;
      }
    }
    return null;
  }

  async getStationList(page = 1, size = 30): Promise<DeyeStationList | null> {
    return (await this.request("POST", "/station/list", {
      page,
      size,
    })) as DeyeStationList | null;
  }

  async getStationData(stationId: number): Promise<DeyeStationData | null> {
    return (await this.request("POST", "/station/latest", {
      stationId: stationId,
    })) as DeyeStationData | null;
  }
}
