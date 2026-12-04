import {
  Completion,
  CompletionContext,
  CompletionResult,
} from "@codemirror/autocomplete";
import {
  MEASUREMENT_MEMBERS,
  REQUEST_METHODS,
  STATION_MEMBERS,
  TEMPLATE_DATA_MEMBERS,
} from "./templateSchema";

/**
 * JavaScript autocomplete for message templates.
 *
 * The Processor renders the three message fields as JavaScript bodies, so the
 * editor offers the same names the renderer will actually provide: the station
 * entry's measurement keys and station fields, the six request methods, and the
 * top-level `data` keys.
 *
 * Suggestions are deliberately scoped to what the template can reach. A bare
 * word offers the top-level template data plus the JavaScript keywords an admin
 * is likely to want; a member access (`station.<tab>`) offers only that
 * object's own members, so the list stays short enough to read.
 */

/** Keywords offered alongside the template data at the top level. */
const KEYWORDS = [
  "const",
  "let",
  "return",
  "if",
  "else",
  "for",
  "of",
  "in",
  "while",
  "function",
  "class",
  "new",
  "typeof",
  "instanceof",
  "Math",
  "JSON",
  "Date",
  "String",
  "Number",
  "Boolean",
  "Array",
  "Object",
  "true",
  "false",
  "null",
  "undefined",
];

/** The receiver a member access is being made on, and its members. */
const MEMBER_SOURCES: Record<string, string[]> = {
  station: STATION_MEMBERS,
  stations: STATION_MEMBERS,
  current: MEASUREMENT_MEMBERS,
  previous: MEASUREMENT_MEMBERS,
  data: TEMPLATE_DATA_MEMBERS,
};

/**
 * Matches `receiver.partial` at the cursor, capturing both halves.
 *
 * The receiver is restricted to the identifiers a template can actually hold,
 * so `foo.bar(station.baz` still resolves `station` rather than `bar`.
 */
const MEMBER_ACCESS = /(\w+)\s*\.\s*(\w*)$/;

/**
 * Builds the completion list for a member access.
 *
 * A request method is marked as such so the editor can distinguish a call from
 * a field, and its parameters are surfaced in the completion's detail line.
 */
function memberCompletions(members: string[], partial: string): Completion[] {
  return members
    .filter((member) => member.startsWith(partial))
    .map((member) => {
      const params = REQUEST_METHODS[member];
      if (!params) {
        return { label: member, type: "property" };
      }
      return {
        label: member,
        type: "method",
        detail: `(${params.join(", ")})`,
      };
    });
}

export function javascriptAutocomplete(
  context: CompletionContext,
): CompletionResult | null {
  const word = context.matchBefore(/\w*/);
  if (!word || (word.from === word.to && !context.explicit)) {
    return null;
  }

  const line = context.state.doc.lineAt(context.pos).text;
  const member = line.match(MEMBER_ACCESS);

  if (member) {
    const [, receiver, partial] = member;
    const members = MEMBER_SOURCES[receiver];
    if (!members) return null;

    return {
      from: word.from,
      options: memberCompletions(members, partial),
    };
  }

  const options: Completion[] = [
    ...TEMPLATE_DATA_MEMBERS.map((label) => ({
      label,
      type: "variable" as const,
    })),
    ...KEYWORDS.map((label) => ({ label, type: "keyword" as const })),
  ];

  return { from: word.from, options };
}
