import { describe, expect, it } from "vitest";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { javascriptAutocomplete } from "./javascriptAutocomplete";
import { REQUEST_METHODS } from "./templateSchema";

/**
 * Builds a completion context at the end of `source`.
 *
 * The real editor supplies a `CompletionContext` with the document and cursor;
 * constructing one from an `EditorState` keeps the test at the same boundary
 * without mounting CodeMirror.
 */
function contextFor(source: string): CompletionContext {
  const state = EditorState.create({ doc: source });
  return new CompletionContext(state, source.length, false);
}

/** Labels the source would offer, in order. */
function labelsFor(source: string): string[] {
  const result = javascriptAutocomplete(contextFor(source));
  return (result?.options ?? []).map((option) => option.label);
}

describe("javascriptAutocomplete", () => {
  it("offers the request methods on a station entry", () => {
    expect(labelsFor("station.get_")).toEqual(Object.keys(REQUEST_METHODS));
  });

  it("marks a request method as a method and shows its parameters", () => {
    const result = javascriptAutocomplete(
      contextFor("station.get_average_min"),
    );
    const option = result?.options.find(
      (candidate) => candidate.label === "get_average_minutes",
    );
    expect(option?.type).toBe("method");
    expect(option?.detail).toBe("(column, minutes)");
  });

  it("offers the measurement pair and station fields on a station entry", () => {
    expect(labelsFor("station.c")).toEqual(["current", "connection_status"]);
    expect(labelsFor("station.p")).toEqual(["previous"]);
    expect(labelsFor("station.get_")).toEqual(Object.keys(REQUEST_METHODS));
    expect(labelsFor("station.battery_")).toEqual(["battery_capacity"]);
  });

  it("does not offer measurement keys directly on a station entry", () => {
    // `station.battery_soc` is not a member; the measurement keys live on
    // `station.current` / `station.previous`. `battery_capacity` is a station
    // field, so it is offered.
    expect(labelsFor("station.battery_")).toEqual(["battery_capacity"]);
    expect(labelsFor("station.discharge_")).toEqual([]);
  });

  it("offers measurement keys on the current measurement", () => {
    expect(labelsFor("station.current.batt")).toEqual([
      "battery_power",
      "battery_soc",
    ]);
  });

  it("offers the template data keys at the top level", () => {
    expect(labelsFor("sta")).toEqual(
      expect.arrayContaining(["stations", "station", "now", "last_sent_time"]),
    );
  });

  it("does not offer station members on a measurement object", () => {
    expect(labelsFor("station.current.get_")).toEqual([]);
  });

  it("returns nothing for an empty document without an explicit request", () => {
    expect(javascriptAutocomplete(contextFor(""))).toBeNull();
  });
});
