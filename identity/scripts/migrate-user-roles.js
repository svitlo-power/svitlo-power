/**
 * Phase 7.9 (#265) role backfill for an existing Identity database.
 *
 * Run manually in mongosh connected to the Identity database:
 *
 *   use svitlo_power_identity
 *   // paste this complete file
 *
 * Defaults to a dry run. Set IDENTITY_ROLE_MIGRATION_OPTIONS.dryRun = false
 * and call main() again to write `roles` for users that do not have them.
 * Both source flags are preserved as distinct roles.
 */
var IDENTITY_ROLE_MIGRATION_OPTIONS =
  globalThis.IDENTITY_ROLE_MIGRATION_OPTIONS || {
    dryRun: true,
  };
globalThis.IDENTITY_ROLE_MIGRATION_OPTIONS = IDENTITY_ROLE_MIGRATION_OPTIONS;

function rolesFromLegacyFlags(user) {
  if (Array.isArray(user.roles) && user.roles.length > 0) {
    return Array.from(
      new Set(
        user.roles.filter((role) => role === "admin" || role === "reporter"),
      ),
    );
  }
  // Legacy is_admin is intentionally ignored; roles follow is_reporter.
  return user.is_reporter ? ["reporter"] : ["admin"];
}

async function main() {
  const options = IDENTITY_ROLE_MIGRATION_OPTIONS;
  const users = db.getCollection("users");
  const cursor = users.find({});
  let total = 0;
  let planned = 0;
  let written = 0;

  while (await cursor.hasNext()) {
    const user = await cursor.next();
    total += 1;
    const roles = rolesFromLegacyFlags(user);
    const currentRoles = Array.isArray(user.roles) ? user.roles : [];
    if (JSON.stringify(roles) === JSON.stringify(currentRoles)) continue;
    planned += 1;
    if (!options.dryRun) {
      await users.updateOne({ _id: user._id }, { $set: { roles } });
      written += 1;
    }
  }

  print(
    JSON.stringify(
      {
        dryRun: options.dryRun,
        total,
        planned,
        written,
      },
      null,
      2,
    ),
  );
}

main();
