/**
 * Field-level change capture for the audit log (Phase 6.2b, #218).
 *
 * Only fields whose value actually changed are recorded, each with its
 * previous and new value plus the value's data type. The type is stored
 * because the audit trail is the only place a historical value survives:
 * without it a reader cannot tell `1` from `"1"` or a date from a string
 * once the document itself has moved on.
 *
 * Secrets never enter the trail: fields named in {@link SECRET_FIELDS} (and
 * any field whose name contains `secret`, `password`, `token` or `api_key`)
 * are recorded as a bare `changed` marker with no values. Redaction applies
 * at every nesting level, so a secret inside an object-valued field (e.g. a
 * settings `value` map) is redacted too; equality still compares the raw
 * values, so a changed secret registers as a change.
 */

/** One changed field: previous value, new value, and the value's data type. */
export interface FieldChange {
  field: string;
  /** Previous value; `null` when the field was absent (create). */
  prev: unknown;
  /** New value; `null` when the field was removed (delete). */
  next: unknown;
  /** Data type of the new value (`string`, `number`, `boolean`, `date`, `object`, `array`, `null`). */
  type: string;
}

/** Marker recorded instead of values for secret fields. */
export const SECRET_CHANGED = "changed";

/** Field names that must never be written to the audit trail with values. */
const SECRET_FIELDS = new Set([
  "token",
  "password",
  "password_reset_token",
  "reset_token_expiration",
  "api_key",
  "app_secret",
]);

function isSecretField(field: string): boolean {
  const name = field.toLowerCase();
  return (
    SECRET_FIELDS.has(name) ||
    name.includes("secret") ||
    name.includes("password") ||
    name.includes("token") ||
    name.includes("api_key")
  );
}

/** Data type label stored with each change, for display after the fact. */
export function auditValueType(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return "date";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * Normalises a value for storage: ObjectIds become hex strings, Dates stay
 * Dates (BSON date), and plain objects/arrays are deep-copied so later
 * mutation of the source document cannot rewrite history.
 */
export function auditValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === "object") {
    const maybeId = value as { toHexString?: unknown; _bsontype?: string };
    if (typeof maybeId.toHexString === "function") {
      return (maybeId.toHexString as () => string).call(value);
    }
    if (Array.isArray(value)) return value.map(auditValue);
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      out[key] = auditValue(entry);
    }
    return out;
  }
  return value;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  const left = auditValue(a);
  const right = auditValue(b);
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((entry, index) => valuesEqual(entry, right[index]))
    );
  }
  if (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object"
  ) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key) =>
        valuesEqual(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        ),
      )
    );
  }
  return left === right;
}

/**
 * Replaces secret-named values with the `changed` marker at every nesting
 * level of an already-normalised value. Applied only when recording a
 * change, never for equality: two different secrets must still diff.
 */
function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      out[key] = isSecretField(key) ? SECRET_CHANGED : redactSecrets(entry);
    }
    return out;
  }
  return value;
}

function change(field: string, prev: unknown, next: unknown): FieldChange {
  if (isSecretField(field)) {
    return {
      field,
      prev: SECRET_CHANGED,
      next: SECRET_CHANGED,
      type: "string",
    };
  }
  return {
    field,
    prev: redactSecrets(auditValue(prev)),
    next: redactSecrets(auditValue(next)),
    type: auditValueType(next),
  };
}

/**
 * Diffs `prev` against `next` over the union of their keys and returns only
 * the fields that changed. `prev` may be null (create: every field of `next`
 * is a change from absent) and `next` may be null (delete: every field of
 * `prev` is a change to absent).
 */
export function diffChanges(
  prev: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): FieldChange[] {
  const fields = new Set<string>([
    ...Object.keys(prev ?? {}),
    ...Object.keys(next ?? {}),
  ]);
  const changes: FieldChange[] = [];
  for (const field of fields) {
    // An explicit `undefined` in `next` means "not written" (Mongoose drops
    // undefined in $set), not "removed": recording it would fabricate a
    // change-to-null the storage never saw. Absent keys still diff as
    // removals (deleteChanges passes next=null, where no key is present).
    if (next !== null && field in next && next[field] === undefined) {
      continue;
    }
    const before = prev?.[field] ?? null;
    const after = next?.[field] ?? null;
    if (!valuesEqual(before, after)) {
      changes.push(change(field, before, after));
    }
  }
  return changes;
}

/** Every field of a created document, as changes from absent. */
export function createChanges(next: Record<string, unknown>): FieldChange[] {
  return diffChanges(null, next);
}

/** Every field of a deleted document, as changes to absent. */
export function deleteChanges(prev: Record<string, unknown>): FieldChange[] {
  return diffChanges(prev, null);
}
