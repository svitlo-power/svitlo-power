import { describe, expect, it } from "vitest";
import {
  checkMeasurementActuality,
  checkTemplateActuality,
} from "./templateActuality";
import { MEASUREMENT_KEYS, STATION_MEMBERS } from "./templateSchema";

describe("checkTemplateActuality", () => {
  it("accepts every documented station member", () => {
    const source = STATION_MEMBERS.map((member) => `station.${member};`).join(
      "\n",
    );
    expect(checkTemplateActuality(source)).toEqual([]);
  });

  it("accepts every documented measurement key through current", () => {
    const source = MEASUREMENT_KEYS.map(
      (key) => `station.current.${key};`,
    ).join("\n");
    expect(checkTemplateActuality(source)).toEqual([]);
  });

  it("flags a measurement key read directly off the station entry", () => {
    // The measurement keys live on `current` / `previous`, not on the entry.
    const diagnostics = checkTemplateActuality("station.battery_soc;");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain("battery_soc");
  });

  it("flags a field the schema does not provide", () => {
    const diagnostics = checkTemplateActuality("station.battery_soc_typo;");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain("battery_soc_typo");
    expect(diagnostics[0].severity).toBe("warning");
  });

  it("does not flag a receiver the template declared itself", () => {
    expect(
      checkTemplateActuality("const helper = { a: 1 }; helper.a;"),
    ).toEqual([]);
  });

  it("does not flag an assignment as a stale read", () => {
    expect(checkTemplateActuality("station.added_later = 1;")).toEqual([]);
  });

  it("flags a request method called with too few arguments", () => {
    const diagnostics = checkTemplateActuality("station.get_average();");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toContain("expects 1 argument");
  });

  it("accepts a request method called with its documented arguments", () => {
    expect(
      checkTemplateActuality("station.get_average('discharge_power');"),
    ).toEqual([]);
  });

  it("counts a nested call as one argument", () => {
    expect(
      checkTemplateActuality("station.get_average_minutes(String(1), 30);"),
    ).toEqual([]);
  });
});

describe("checkMeasurementActuality", () => {
  it("reports a measurement missing the keys the binding needs", () => {
    const diagnostics = checkMeasurementActuality({ battery_soc: 100 });
    expect(diagnostics.map((entry) => entry.message).join(" ")).toContain(
      "station_id",
    );
    expect(diagnostics.every((entry) => entry.severity === "error")).toBe(true);
  });

  it("accepts a measurement carrying both binding keys", () => {
    expect(checkMeasurementActuality({ id: "a", station_id: "b" })).toEqual([]);
  });

  it("returns nothing when there is no measurement to check", () => {
    expect(checkMeasurementActuality(undefined)).toEqual([]);
  });
});
