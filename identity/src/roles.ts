/**
 * Identity account roles (Phase 7.9, #265).
 *
 * Roles are stored as a list so a user can hold both `admin` and `reporter`.
 * `report_mode` is an account attribute, not a role.
 */
export const IDENTITY_ROLES = ["admin", "reporter"] as const;

export type IdentityRole = (typeof IDENTITY_ROLES)[number];

export const ADMIN_ROLE: IdentityRole = "admin";
export const REPORTER_ROLE: IdentityRole = "reporter";

export function isIdentityRole(value: unknown): value is IdentityRole {
  return (
    typeof value === "string" &&
    (IDENTITY_ROLES as readonly string[]).includes(value)
  );
}

/** Normalizes a role list while preserving order and removing duplicates. */
export function normalizeRoles(value: unknown): IdentityRole[] {
  if (!Array.isArray(value)) return [];
  const roles = new Set<IdentityRole>();
  for (const entry of value) {
    if (isIdentityRole(entry)) roles.add(entry);
  }
  return [...roles];
}

/**
 * Maps the legacy `is_admin` and `is_reporter` flags to roles.
 *
 * Both flags are preserved when set so combined-role accounts do not lose the
 * admin grant when migrated.
 */
export function rolesFromLegacyFlags(flags: {
  isAdmin?: boolean | null;
  isReporter?: boolean | null;
}): IdentityRole[] {
  const roles = new Set<IdentityRole>();
  if (flags.isAdmin) roles.add(ADMIN_ROLE);
  if (flags.isReporter) roles.add(REPORTER_ROLE);
  return [...roles];
}

/**
 * Roles implied by the legacy admin UI `isReporter` checkbox.
 *
 * The legacy UI is binary: non-reporters are administrators. New code can pass
 * an explicit roles list to create a combined account.
 */
export function rolesFromIsReporter(isReporter: boolean): IdentityRole[] {
  return isReporter ? [REPORTER_ROLE] : [ADMIN_ROLE];
}

export function rolesInclude(
  roles: readonly string[] | undefined | null,
  role: IdentityRole,
): boolean {
  return Array.isArray(roles) && roles.includes(role);
}
