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
 * Maps the legacy `is_reporter` flag to roles.
 *
 * The old `is_admin` field was a legacy error and is intentionally ignored.
 * Non-reporters keep the legacy admin behavior; a stored role list can still
 * express combined admin+reporter grants.
 */
export function rolesFromLegacyFlags(flags: {
  isReporter?: boolean | null;
}): IdentityRole[] {
  return rolesFromIsReporter(Boolean(flags.isReporter));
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
