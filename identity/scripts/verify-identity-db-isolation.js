/**
 * Verifies credential isolation for the dedicated Identity Service DB user.
 *
 * Run as the provisioned identity user:
 *   mongosh "$IDENTITY_MONGO_URI" --file identity/scripts/verify-identity-db-isolation.js
 *
 * Environment variables:
 *   IDENTITY_MONGO_DB (default: "svitlo_power_identity")
 *   MONGO_DB          (default: "svitlo-power")
 */
const identityDbName = (
  process.env.IDENTITY_MONGO_DB || "svitlo_power_identity"
).trim();
const mainDbName = (process.env.MONGO_DB || "svitlo-power").trim();

const UNAUTHORIZED_CODE = 13;

function assertUnauthorized(label, fn) {
  try {
    fn();
  } catch (err) {
    if (err && err.code === UNAUTHORIZED_CODE) {
      print(`[PASS] ${label} denied with Unauthorized (code 13)`);
      return;
    }
    throw new Error(
      `[FAIL] ${label} threw unexpected error (${err && err.code}): ${err && err.message}`,
      { cause: err },
    );
  }
  throw new Error(`[FAIL] ${label} succeeded but MUST be denied`);
}

// 1. Identity DB read/write must succeed.
const idDb = db.getSiblingDB(identityDbName);
const probeId = `_isolation_probe_${Date.now()}`;
idDb.oidc_payloads.insertOne({
  kind: "_IsolationProbe",
  id: probeId,
  payload: { ok: true },
  expiresAt: new Date(Date.now() + 60_000),
});
const doc = idDb.oidc_payloads.findOne({
  kind: "_IsolationProbe",
  id: probeId,
});
if (!doc || !doc.payload || doc.payload.ok !== true) {
  throw new Error(`[FAIL] Could not read probe document in ${identityDbName}`);
}
idDb.oidc_payloads.deleteOne({ kind: "_IsolationProbe", id: probeId });
print(`[PASS] read/write/delete in "${identityDbName}" succeeded`);

// 2. Main DB read must be denied.
const mainDb = db.getSiblingDB(mainDbName);
assertUnauthorized(`read from "${mainDbName}.users"`, () => {
  mainDb.users.findOne();
});

// 3. Main DB write must be denied.
assertUnauthorized(`write to "${mainDbName}.users"`, () => {
  mainDb.users.insertOne({ _isolation_probe: true });
});

// 4. Cluster-wide listDatabases (all DBs) must be denied, and authorized list must only contain identityDb.
assertUnauthorized("admin listDatabases (all)", () => {
  db.adminCommand({ listDatabases: 1, authorizedDatabases: false });
});
const authList = db.adminCommand({
  listDatabases: 1,
  authorizedDatabases: true,
});
const visibleNames = (authList.databases || []).map((d) => d.name);
if (visibleNames.includes(mainDbName)) {
  throw new Error(
    `[FAIL] "${mainDbName}" is visible in authorizedDatabases: ${JSON.stringify(visibleNames)}`,
  );
}
print(
  `[PASS] authorizedDatabases excludes "${mainDbName}" (visible: ${JSON.stringify(visibleNames)})`,
);

print("[identity-db] All isolation checks PASSED.");
