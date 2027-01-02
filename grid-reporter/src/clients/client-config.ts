import type { DeyeCredentials } from "@svitlo-power/shared-typescript";

/**
 * One reporter client, mirroring the Python `ClientConfig` dataclass.
 *
 * Credentials may be nested under `deye` or flat on the entry; the flat shape
 * is the fallback when no `deye` object is present.
 */
export interface ClientConfig {
  clientId: string;
  stationId: number;
  deye: DeyeCredentials;
  pollInterval: number | null;
  extDataUrl: string | null;
  extDataToken: string | null;
}

export interface ClientConfigDefaults {
  deyeBaseUrl: string | null;
}

function text(value: unknown): string {
  return value ? String(value) : "";
}

function optionalText(value: unknown): string | null {
  return value ? String(value) : null;
}

function integerField(value: unknown, name: string): number {
  if (typeof value === "string" && value.trim() === "") {
    throw new Error(`Invalid ${name}`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid ${name}`);
  }
  return Math.trunc(parsed);
}

/**
 * Parses one `clients.json` entry. Throws on anything the Python
 * `ClientConfig.from_dict` would reject (missing client_id/station_id, missing
 * DEYE credentials, non-integer numbers) so the caller can log and skip it.
 */
export function parseClientConfig(
  data: unknown,
  defaults: ClientConfigDefaults,
): ClientConfig {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Client config must be an object");
  }
  const record = data as Record<string, unknown>;
  const deyeRaw = record.deye !== undefined ? record.deye : record;
  if (
    deyeRaw === null ||
    typeof deyeRaw !== "object" ||
    Array.isArray(deyeRaw)
  ) {
    throw new Error("Invalid DEYE credentials");
  }
  const deye = deyeRaw as Record<string, unknown>;

  const pollInterval =
    record.poll_interval === null || record.poll_interval === undefined
      ? null
      : integerField(record.poll_interval, "poll_interval");

  const baseUrl = text(deye.base_url) || defaults.deyeBaseUrl || "";
  const appId = text(deye.app_id);
  const appSecret = text(deye.app_secret);
  const email = text(deye.email);
  const password = text(deye.password);

  if (!baseUrl || !appId || !appSecret || !email || !password) {
    throw new Error("Missing DEYE credentials");
  }

  if (record.client_id === undefined || record.client_id === null) {
    throw new Error("Missing client_id");
  }
  if (record.station_id === undefined || record.station_id === null) {
    throw new Error("Missing station_id");
  }

  return {
    clientId: String(record.client_id),
    stationId: integerField(record.station_id, "station_id"),
    deye: { baseUrl, appId, appSecret, email, password },
    pollInterval,
    extDataUrl: optionalText(record.ext_data_url),
    extDataToken: optionalText(record.ext_data_token),
  };
}
