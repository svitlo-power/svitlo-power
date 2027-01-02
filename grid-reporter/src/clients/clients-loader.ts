import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseClientConfig, type ClientConfig } from "./client-config.js";

export interface ClientsLoaderOptions {
  clientsPath: string;
  deyeBaseUrl: string | null;
}

export interface LoadedClients {
  clients: ClientConfig[];
  /** Problems worth logging: missing file, unreadable JSON, invalid entries. */
  warnings: string[];
  errors: string[];
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function clientFiles(path: string): string[] {
  if (!isDirectory(path)) return [path];
  return readdirSync(path)
    .filter((entry) => entry.toLowerCase().endsWith(".json"))
    .sort()
    .map((entry) => join(path, entry));
}

/**
 * Loads clients from a file or a directory of `*.json` files, reproducing the
 * Python `load_clients` behaviour: `{"clients": [...]}`, a bare array, or a
 * single object; invalid entries are reported and skipped, never fatal.
 */
export function loadClients(options: ClientsLoaderOptions): LoadedClients {
  const { clientsPath, deyeBaseUrl } = options;
  const warnings: string[] = [];
  const errors: string[] = [];
  const clients: ClientConfig[] = [];

  let files: string[];
  try {
    files = clientFiles(clientsPath);
  } catch (error) {
    errors.push(
      `Failed to list clients path ${clientsPath}: ${describe(error)}`,
    );
    return { clients, warnings, errors };
  }

  for (const filePath of files) {
    if (!existsSync(filePath)) {
      warnings.push(`Clients file missing: ${filePath}`);
      continue;
    }

    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(filePath, "utf8"));
    } catch (error) {
      errors.push(
        `Failed to read clients file ${filePath}: ${describe(error)}`,
      );
      continue;
    }

    let items: unknown[];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (
      raw !== null &&
      typeof raw === "object" &&
      "clients" in (raw as Record<string, unknown>)
    ) {
      const value = (raw as Record<string, unknown>).clients;
      items = Array.isArray(value) ? value : [value];
    } else {
      items = [raw];
    }

    for (const item of items) {
      try {
        clients.push(parseClientConfig(item, { deyeBaseUrl }));
      } catch (error) {
        errors.push(`Invalid client config in ${filePath}: ${describe(error)}`);
      }
    }
  }

  return { clients, warnings, errors };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
