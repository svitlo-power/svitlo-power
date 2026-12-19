/**
 * Idempotent mongosh provisioning script for the isolated Identity Service DB.
 *
 * Run as a MongoDB admin/root user via:
 *   mongosh "$MONGO_ADMIN_URI" --file identity/scripts/init-identity-db.js
 * Or mounted into /docker-entrypoint-initdb.d/ for fresh Mongo containers.
 *
 * Environment variables:
 *   IDENTITY_MONGO_DB       (default: "svitlo_power_identity")
 *   IDENTITY_MONGO_USER     (default: "identity_app")
 *   IDENTITY_MONGO_PASSWORD (required)
 *   MONGO_DB                (default: "svitlo-power", used only for the safety check)
 */
const mainDbName = (process.env.MONGO_DB || "svitlo-power").trim();
const identityDbName = (
  process.env.IDENTITY_MONGO_DB || "svitlo_power_identity"
).trim();
const identityUser = (process.env.IDENTITY_MONGO_USER || "identity_app").trim();
const identityPassword = (process.env.IDENTITY_MONGO_PASSWORD || "").trim();

if (!identityDbName) {
  throw new Error("IDENTITY_MONGO_DB must not be empty");
}
if (identityDbName === mainDbName) {
  throw new Error(
    `IDENTITY_MONGO_DB ("${identityDbName}") must differ from MONGO_DB ("${mainDbName}")`,
  );
}
if (!identityUser) {
  throw new Error("IDENTITY_MONGO_USER must not be empty");
}
if (!identityPassword) {
  throw new Error(
    "IDENTITY_MONGO_PASSWORD must be set to provision the identity database user",
  );
}

const identityDb = db.getSiblingDB(identityDbName);
const targetRoles = [{ role: "readWrite", db: identityDbName }];

const existing = identityDb.getUser(identityUser);
if (existing) {
  identityDb.updateUser(identityUser, {
    pwd: identityPassword,
    roles: targetRoles,
  });
  print(
    `[identity-db] Updated user "${identityUser}" with readWrite on "${identityDbName}" only.`,
  );
} else {
  identityDb.createUser({
    user: identityUser,
    pwd: identityPassword,
    roles: targetRoles,
  });
  print(
    `[identity-db] Created user "${identityUser}" with readWrite on "${identityDbName}" only.`,
  );
}

// Ensure core collections and indexes exist up front.
identityDb.users.createIndex({ sub: 1 }, { unique: true, name: "uniq_sub" });
identityDb.users.createIndex({ name: 1 }, { unique: true, name: "uniq_name" });
identityDb.users.createIndex(
  { password_reset_token: 1 },
  { sparse: true, name: "idx_password_reset_token" },
);
identityDb.users.createIndex(
  { api_key: 1 },
  {
    unique: true,
    name: "uniq_api_key",
    partialFilterExpression: { api_key: { $type: "string" } },
  },
);

// Ensure login_history exists as a timeseries collection before indexing it.
try {
  identityDb.createCollection("login_history", {
    timeseries: {
      timeField: "login_time",
      metaField: "user_id",
      granularity: "seconds",
    },
  });
} catch (e) {
  // NamespaceExists: already created by an earlier boot or by hand.
  if (e.code !== 48) throw e;
}

identityDb.login_history.createIndex(
  { user_id: 1, login_time: -1 },
  { name: "idx_user_login_time_desc" },
);

identityDb.oidc_payloads.createIndex(
  { kind: 1, id: 1 },
  { unique: true, name: "uniq_kind_id" },
);
identityDb.oidc_payloads.createIndex(
  { grantId: 1 },
  { sparse: true, name: "idx_grant_id" },
);
identityDb.oidc_payloads.createIndex(
  { userCode: 1 },
  { sparse: true, name: "idx_user_code" },
);
identityDb.oidc_payloads.createIndex(
  { uid: 1 },
  { sparse: true, name: "idx_uid" },
);
identityDb.oidc_payloads.createIndex(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: "ttl_expires_at" },
);

print(`[identity-db] Ensured indexes on "${identityDbName}".`);
