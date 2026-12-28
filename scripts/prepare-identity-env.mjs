#!/usr/bin/env node
/**
 * Prepare the Phase 7 Identity production settings in .env.
 *
 * The script is idempotent: existing non-empty values are preserved unless
 * --force is passed. It generates missing secrets and an RS256 JWKS, and can
 * align the public admin-host URL settings via --admin-url.
 *
 * Usage:
 *   node scripts/prepare-identity-env.mjs --admin-url https://admin.example.com
 *   node scripts/prepare-identity-env.mjs --env-file /path/to/.env --force
 */
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");

function usage() {
  console.log(`Usage: node scripts/prepare-identity-env.mjs [options]

Options:
  --admin-url <url>   Public admin UI origin, e.g. https://admin.example.com
  --env-file <path>   Target env file (default: <repo>/.env)
  --force             Rotate Identity-owned values that are already set
  --force-shared      Also rotate shared values (INTERNAL_API_TOKEN, JWT_SECRET_KEY, SECRET_KEY)
  --help              Show this help

Existing values are preserved by default. Rotating shared values requires an
explicit --force-shared because other services may depend on them.

The script never prints generated secret values. Back up the resulting .env
securely and never commit it.`);
}

function parseArgs(argv) {
  const args = {
    envFile: resolve(repoRoot, ".env"),
    adminUrl: undefined,
    force: false,
    forceShared: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--admin-url") {
      args.adminUrl = argv[++index];
    } else if (arg === "--env-file") {
      args.envFile = resolve(argv[++index]);
    } else if (arg === "--force") {
      args.force = true;
    } else if (arg === "--force-shared") {
      args.forceShared = true;
    } else if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (args.adminUrl !== undefined) {
    const parsed = new URL(args.adminUrl);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("--admin-url must use http:// or https://");
    }
    args.adminUrl = args.adminUrl.replace(/\/+$/, "");
  }
  return args;
}

function randomSecret(bytes = 32) {
  return randomBytes(bytes).toString("hex");
}

function randomCookieKeys() {
  return [
    randomBytes(32).toString("base64url"),
    randomBytes(32).toString("base64url"),
  ].join(",");
}

function generateJwksJson() {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = privateKey.export({ format: "jwk" });
  const keyId = `identity-${createHash("sha256")
    .update(jwk.n)
    .digest("hex")
    .slice(0, 16)}`;
  return JSON.stringify({
    keys: [
      {
        ...jwk,
        kid: keyId,
        use: "sig",
        alg: "RS256",
      },
    ],
  });
}

function readEnvLines(path) {
  const text = readFileSync(path, "utf8");
  return text.split(/\r?\n/);
}

function parseEnv(lines) {
  const values = new Map();
  for (const line of lines) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match) values.set(match[1], match[2]);
  }
  return values;
}

function setValue(lines, key, value, { force, onlyIfEmpty = true }) {
  const existingIndex = lines.findIndex((line) =>
    line.startsWith(`${key}=`),
  );
  const existingValue =
    existingIndex >= 0 ? lines[existingIndex].slice(key.length + 1) : "";
  const isSet = existingValue.trim().length > 0;
  if (isSet && !force && onlyIfEmpty) {
    return { changed: false, existed: true };
  }
  if (existingIndex >= 0) {
    if (lines[existingIndex] !== `${key}=${value}`) {
      lines[existingIndex] = `${key}=${value}`;
      return { changed: true, existed: true };
    }
    return { changed: false, existed: true };
  }
  lines.push(`${key}=${value}`);
  return { changed: true, existed: false };
}

const args = parseArgs(process.argv.slice(2));
const samplePath = resolve(repoRoot, ".env.sample");
let createdFromSample = false;
if (!existsSync(args.envFile)) {
  if (!existsSync(samplePath)) {
    throw new Error(`Neither ${args.envFile} nor .env.sample exists`);
  }
  copyFileSync(samplePath, args.envFile);
  createdFromSample = true;
  console.log(`Created ${args.envFile} from .env.sample`);
}

const originalLines = readEnvLines(args.envFile);
const lines = [...originalLines];
const existing = parseEnv(originalLines);
const adminUrl =
  args.adminUrl ||
  (existing.get("ADMIN_UI_BASE_URL") || "").trim().replace(/\/+$/, "");
if (!adminUrl || adminUrl.includes("localhost")) {
  console.warn(
    "Warning: ADMIN_UI_BASE_URL is localhost or unset. Pass --admin-url for production.",
  );
}

const identityMongoPassword =
  existing.get("IDENTITY_MONGO_PASSWORD") &&
  existing.get("IDENTITY_MONGO_PASSWORD").trim()
    ? existing.get("IDENTITY_MONGO_PASSWORD").trim()
    : randomSecret(24);

const generated = [];

function setSecret(key, factory, { shared = false } = {}) {
  const result = setValue(lines, key, factory(), {
    force: shared ? args.forceShared : args.force,
    onlyIfEmpty: true,
  });
  if (result.changed && !result.existed) generated.push(key);
  else if (result.changed) generated.push(`${key} (rotated)`);
}

setSecret("INTERNAL_API_TOKEN", () => randomSecret(32), { shared: true });
setSecret("JWT_SECRET_KEY", () => randomSecret(48), { shared: true });
setSecret("SECRET_KEY", () => randomSecret(32), { shared: true });
setSecret("IDENTITY_COOKIE_KEYS", randomCookieKeys);
setSecret("IDENTITY_JWKS_JSON", generateJwksJson);
setSecret("IDENTITY_ADMIN_BFF_CLIENT_SECRET", () => randomSecret(32));
setSecret("IDENTITY_PROCESSING_CLIENT_SECRET", () => randomSecret(32));
setSecret("IDENTITY_APP_BFF_CLIENT_SECRET", () => randomSecret(32));

const mongoUser = (existing.get("IDENTITY_MONGO_USER") || "identity_app").trim();
const mongoDb = (
  existing.get("IDENTITY_MONGO_DB") || "svitlo_power_identity"
).trim();
const currentMongoPassword = (existing.get("IDENTITY_MONGO_PASSWORD") || "").trim();
const finalMongoPassword =
  args.force || !currentMongoPassword
    ? identityMongoPassword
    : currentMongoPassword;
setValue(lines, "IDENTITY_MONGO_USER", mongoUser, {
  force: false,
  onlyIfEmpty: true,
});
setValue(lines, "IDENTITY_MONGO_DB", mongoDb, {
  force: false,
  onlyIfEmpty: true,
});
const mongoPasswordResult = setValue(
  lines,
  "IDENTITY_MONGO_PASSWORD",
  finalMongoPassword,
  { force: args.force, onlyIfEmpty: true },
);
if (mongoPasswordResult.changed) {
  generated.push(
    mongoPasswordResult.existed
      ? "IDENTITY_MONGO_PASSWORD (rotated)"
      : "IDENTITY_MONGO_PASSWORD",
  );
}
const mongoUriKey = "IDENTITY_MONGO_URI";
const currentMongoUri = (existing.get(mongoUriKey) || "").trim();
if (
  args.force ||
  !currentMongoUri ||
  currentMongoUri.includes("change-me")
) {
  const mongoUri =
    `mongodb://${encodeURIComponent(mongoUser)}:${encodeURIComponent(finalMongoPassword)}` +
    `@svitlo-power-mongo:27017/${mongoDb}?authSource=${mongoDb}`;
  setValue(lines, mongoUriKey, mongoUri, { force: true, onlyIfEmpty: false });
}

if (adminUrl) {
  setValue(lines, "ADMIN_UI_BASE_URL", adminUrl, {
    force: true,
    onlyIfEmpty: false,
  });
  setValue(lines, "IDENTITY_ISSUER", adminUrl, {
    force: true,
    onlyIfEmpty: false,
  });
  setValue(lines, "IDENTITY_PROXY_PATH", "/api/identity", {
    force: true,
    onlyIfEmpty: false,
  });
  setValue(
    lines,
    "IDENTITY_ADMIN_UI_REDIRECT_URIS",
    `${adminUrl}/api/auth/oidc/callback`,
    { force: true, onlyIfEmpty: false },
  );
  setValue(
    lines,
    "IDENTITY_ADMIN_UI_POST_LOGOUT_REDIRECT_URIS",
    `${adminUrl}/login`,
    { force: true, onlyIfEmpty: false },
  );
}
setValue(
  lines,
  "IDENTITY_ADMIN_BFF_CLIENT_ID",
  "admin-bff",
  { force: false, onlyIfEmpty: true },
);

const nextText = lines.join("\n");
const changed = nextText !== originalLines.join("\n");
if (changed) {
  if (!createdFromSample) {
    const backup = `${args.envFile}.bak`;
    copyFileSync(args.envFile, backup);
    console.log(`Backed up existing env to ${backup}`);
  }
  writeFileSync(args.envFile, nextText, "utf8");
}

console.log(`Identity env file: ${args.envFile}`);
if (generated.length) {
  console.log(`Generated/updated values: ${generated.join(", ")}`);
} else {
  console.log("No secret values changed.");
}
console.log(
  "\nNext: review .env, provision the isolated Identity DB, migrate users, then " +
    "set FEATURE_USERS_VIA_IDENTITY / FEATURE_LOGIN_HISTORY_VIA_IDENTITY / " +
    "FEATURE_ADMIN_UI_OIDC_ENABLED as needed and deploy via deploy-registry.sh.",
);
