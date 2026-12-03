import {
  Completion,
  CompletionContext,
  CompletionResult,
} from "@codemirror/autocomplete";
import { MEASUREMENT_KEYS, STATION_FIELDS } from "./templateSchema";

/**
 * Jinja2 autocomplete for legacy message templates.
 *
 * The member lists are derived from {@link MEASUREMENT_KEYS} and
 * {@link STATION_FIELDS} rather than spelled out here, so the legacy editor and
 * the JavaScript one suggest the same field names the Processor actually
 * provides. `current` additionally offers the station fields, because a legacy
 * template reads them off the merged station entry.
 */

const STATION_MEMBERS = ["current", "previous", ...STATION_FIELDS];

const CURRENT_MEMBERS = [
  ...MEASUREMENT_KEYS.filter((key) => key !== "id"),
  ...STATION_FIELDS,
];

const PREVIOUS_MEMBERS = MEASUREMENT_KEYS.filter((key) => key !== "id");

const variables: Record<string, Array<string>> = {
  station: STATION_MEMBERS,
  stations: STATION_MEMBERS,
  current: CURRENT_MEMBERS,
  previous: PREVIOUS_MEMBERS,
};

export function jinja2Autocomplete(
  context: CompletionContext,
): CompletionResult | null {
  const word = context.matchBefore(/\w*/);
  if (!word || (word.from === word.to && !context.explicit)) {
    return null;
  }

  const suggestions: Completion[] = [];

  Object.keys(variables).forEach((variable) => {
    suggestions.push({
      label: variable,
      type: "variable",
    });
  });

  const line = context.state.doc.lineAt(context.pos).text;

  const matchArray = line.match(/(\w+)\.(\w*)$/);
  if (matchArray) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const [_, variable, partialMember] = matchArray;
    if (variables[variable]) {
      variables[variable].forEach((member) => {
        if (member.startsWith(partialMember)) {
          suggestions.push({
            label: `${member}`,
            type: "property",
          });
        }
      });
    }
  }

  const matchLoop = line.match(/for\s+(\w+)\s+in\s+(\w+)/);
  if (matchLoop) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const [_, loopVar, arrayVar] = matchLoop;
    if (variables[arrayVar]) {
      variables[arrayVar].forEach((member) => {
        suggestions.push({
          label: `${loopVar}.${member}`,
          type: "property",
        });
      });
    }
  }

  return {
    from: word.from,
    options: suggestions,
  };
}
