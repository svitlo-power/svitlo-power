import {
  MEASUREMENT_KEYS,
  REQUEST_METHODS,
  REQUIRED_MEASUREMENT_KEYS,
  STATION_FIELDS,
  STATION_MEMBERS,
} from "./templateSchema";

/**
 * Static actuality check for a JavaScript message template.
 *
 * "Actuality" here means *does this name still exist*, not *is this value
 * plausible*. The Processor binds a fixed set of station fields, measurement
 * keys and request methods; a template that reads anything else renders as
 * `undefined` (or throws `TypeError: not a function`) rather than failing at
 * save time, so the editor surfaces it while the admin is still typing.
 *
 * The check is deliberately conservative: it only reports a name it can prove
 * is not in the schema, and it never reports a name it cannot resolve. A false
 * positive would train admins to ignore the marker.
 */

/** A diagnostic the editor renders under the offending line. */
export type TemplateDiagnostic = {
  from: number;
  to: number;
  message: string;
  severity: "error" | "warning";
};

/**
 * Member names that are legitimately reachable but are not template data.
 *
 * A template may call any `Array`/`String`/`Math` member on a value it built
 * itself, so those receivers are excluded from the check entirely rather than
 * enumerated.
 */
const UNCHECKED_RECEIVERS = new Set([
  "Math",
  "JSON",
  "Date",
  "String",
  "Number",
  "Boolean",
  "Array",
  "Object",
  "console",
]);

/**
 * Receivers whose members are known, and the members themselves.
 *
 * `current` / `previous` are reached through a station entry, so a legacy
 * template may read the station fields off them as well as the measurement
 * keys; both sets are accepted.
 */
const KNOWN_RECEIVERS: Record<string, Set<string>> = {
  station: new Set(STATION_MEMBERS),
  stations: new Set(STATION_MEMBERS),
  data: new Set(["stations", "station", "now", "last_sent_time", "timeout"]),
  current: new Set([...MEASUREMENT_KEYS, ...STATION_FIELDS]),
  previous: new Set([...MEASUREMENT_KEYS, ...STATION_FIELDS]),
};

/**
 * Members that are themselves receivers, so a chained access resolves.
 *
 * `station.current.battery_soc` matches `current.battery_soc` first, because
 * the regex scans from the left; without this the check would report
 * `current` as an unknown field of `station`.
 */
const NESTED_RECEIVERS = new Set(["current", "previous"]);

/**
 * A member access at the cursor: `receiver.member`, optionally called.
 *
 * Capturing the optional `(` in the same match is what lets one pass classify
 * the access as a read or a call, so a method name is never also reported as an
 * unknown field.
 */
const MEMBER_ACCESS = /(\w+)\s*\.\s*(\w+)\s*(\()?/g;

/**
 * Checks a template's source text against the known schema.
 *
 * `source` is the raw editor contents.
 */
export function checkTemplateActuality(source: string): TemplateDiagnostic[] {
  const diagnostics: TemplateDiagnostic[] = [];
  const seen = new Set<string>();

  for (const match of source.matchAll(MEMBER_ACCESS)) {
    const [text, receiver, member, paren] = match;
    if (UNCHECKED_RECEIVERS.has(receiver)) continue;

    // An unknown receiver is a local the template declared itself; not a
    // stale reference, and not something this check can reason about.
    const members = KNOWN_RECEIVERS[receiver];
    if (!members) continue;

    const start = (match.index ?? 0) + text.indexOf(member);

    if (paren) {
      const params = REQUEST_METHODS[member];
      if (!params) continue;

      // Arity is checked against the parameters the template must supply; the
      // generator binds the rest. A call with too few yields `undefined`,
      // which is worth flagging but is not an error.
      const args = countArguments(
        source,
        (match.index ?? 0) + text.lastIndexOf("("),
      );
      if (args >= params.length) continue;

      const key = `call:${receiver}.${member}`;
      if (seen.has(key)) continue;
      seen.add(key);

      diagnostics.push({
        from: start,
        to: start + member.length,
        message: `'${member}' expects ${params.length} argument(s) (${params.join(
          ", ",
        )}); got ${args}.`,
        severity: "warning",
      });
      continue;
    }

    // A plain read. An assignment (`station.foo = 1`) creates the property,
    // so it is not a stale reference, and a nested receiver
    // (`station.current`) is not a leaf.
    if (/^\s*=(?!=)/.test(source.slice(start + member.length))) continue;
    if (members.has(member) || NESTED_RECEIVERS.has(member)) continue;

    const key = `${receiver}.${member}`;
    if (seen.has(key)) continue;
    seen.add(key);

    diagnostics.push({
      from: start,
      to: start + member.length,
      message: `'${member}' is not a field of '${receiver}'. The Processor provides: ${[
        ...members,
      ]
        .slice(0, 6)
        .join(", ")}…`,
      severity: "warning",
    });
  }

  return diagnostics.sort((a, b) => a.from - b.from);
}

/**
 * Counts the arguments of the call whose `(` is at `openIndex`.
 *
 * Counts top-level commas only, so a nested call or an object literal counts
 * as one argument.
 */
function countArguments(source: string, openIndex: number): number {
  let depth = 0;
  let args = 0;
  let seenToken = false;

  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (index === openIndex) {
      depth = 1;
      continue;
    }
    if ("([{".includes(char)) {
      depth += 1;
    } else if (")]}".includes(char)) {
      depth -= 1;
      if (depth === 0) return seenToken ? args + 1 : args;
    } else if (depth === 1 && char === ",") {
      args += 1;
      seenToken = false;
      continue;
    }
    if (depth >= 1 && !/\s/.test(char)) seenToken = true;
  }
  return seenToken ? args + 1 : args;
}

/**
 * Live actuality: measurement keys the current data does not carry.
 *
 * The Processor returns the rendered `data` alongside the preview, so the
 * editor can compare the newest measurement against the schema. Only the two
 * keys the request binding depends on are treated as errors; the rest are
 * informational, because a reporter may legitimately omit them.
 */
export function checkMeasurementActuality(
  current: Record<string, unknown> | undefined,
): TemplateDiagnostic[] {
  if (!current) return [];

  return REQUIRED_MEASUREMENT_KEYS.filter((key) => !(key in current)).map(
    (key) => ({
      from: 0,
      to: 0,
      message: `The newest measurement has no '${key}', so the request methods are not bound for this station.`,
      severity: "error" as const,
    }),
  );
}
