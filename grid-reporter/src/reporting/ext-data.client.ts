import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import type { ClientConfig } from "../clients/client-config.js";
import { gridReporterConfig } from "../config/grid-reporter.config.js";

export interface GridPowerPayload {
  grid_power: { state: boolean };
}

export function buildAuthorizationHeader(token: string): string {
  return token.toLowerCase().startsWith("bearer ") ? token : `Bearer ${token}`;
}

/**
 * Posts grid-power transitions to the configured ext-data endpoint.
 *
 * Wire contract is byte-compatible with the Python `send_ext_data`:
 * `POST {url}` with `{"grid_power": {"state": bool}}`, the per-client token
 * overriding `EXT_DATA_TOKEN`, and an already-`Bearer `-prefixed token sent
 * unchanged. Any status >= 400, network error or timeout is a failure.
 */
@Injectable()
export class ExtDataClient {
  private readonly logger = new Logger(ExtDataClient.name);
  /** Overridable seam for tests; production uses the global fetch. */
  protected fetchImpl: typeof fetch = fetch;

  constructor(
    @Inject(gridReporterConfig.KEY)
    private readonly config: ConfigType<typeof gridReporterConfig>,
  ) {}

  async send(
    client: ClientConfig,
    payload: GridPowerPayload,
  ): Promise<boolean> {
    const url = client.extDataUrl || this.config.extDataUrl;
    if (!url) {
      this.logger.warn(
        `EXT_DATA_URL missing; skipping client ${client.clientId}`,
      );
      return false;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const token = client.extDataToken || this.config.extDataToken;
    if (token) {
      headers["Authorization"] = buildAuthorizationHeader(token);
    }

    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.config.httpTimeout * 1000),
      });
      if (response.status >= 400) {
        const body = await response.text().catch(() => "");
        this.logger.warn(`EXT_DATA error (${response.status}): ${body}`);
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error(
        `EXT_DATA request failed for ${client.clientId}: ${describe(error)}`,
      );
      return false;
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
