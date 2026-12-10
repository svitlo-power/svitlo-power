/**
 * Yasno outage-schedule validation, mirroring the Python Pydantic models in
 * `shared/python/shared/models/outages_schedule.py`.
 *
 * The wire shapes (`SlotType`, `DayStatus`, `Slot`, `DaySchedule`,
 * `UnitSchedule`, `SchedulesResponse`) already live in `domain.ts`; this
 * module adds the runtime validation the Python `SchedulesResponse` model
 * performs, including the keep-only-`Definite`-slots validator.
 */
import { keepOnlyDefiniteSlots } from "../dashboard-config.js";
import {
  DAY_STATUSES,
  SLOT_TYPES,
  type DaySchedule,
  type DayStatus,
  type OutagesSlot,
  type SlotType,
  type UnitSchedule,
} from "../domain.js";

/** A Yasno region with its providers, as `fetch_regions` normalises it. */
export interface YasnoRegion {
  id: number;
  value: string;
  label: string;
  dsos: YasnoProvider[];
}

export interface YasnoProvider {
  id: number;
  name: string;
}

/** Raised when a Yasno payload does not match the expected shape. */
export class YasnoValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YasnoValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSlotType(value: unknown): value is SlotType {
  return (SLOT_TYPES as readonly string[]).includes(value as string);
}

function isDayStatus(value: unknown): value is DayStatus {
  return (DAY_STATUSES as readonly string[]).includes(value as string);
}

/**
 * Validates one raw slot, mirroring Pydantic's `Slot` model: `start` and
 * `end` must be numbers and `type` a known `SlotType`.
 */
export function parseSlot(value: unknown): OutagesSlot {
  if (!isRecord(value)) {
    throw new YasnoValidationError("Slot must be an object");
  }
  const { start, end, type } = value;
  // Pydantic's `int` fields reject fractional values, so the port does too.
  if (typeof start !== "number" || !Number.isInteger(start)) {
    throw new YasnoValidationError("Slot start must be an integer");
  }
  if (typeof end !== "number" || !Number.isInteger(end)) {
    throw new YasnoValidationError("Slot end must be an integer");
  }
  if (!isSlotType(type)) {
    throw new YasnoValidationError(`Unknown slot type: ${String(type)}`);
  }
  return { start, end, type };
}

/**
 * Validates one raw day, mirroring Pydantic's `DaySchedule`: `slots` a list,
 * `date` a parseable datetime, `status` a known `DayStatus`.
 */
export function parseDaySchedule(value: unknown): DaySchedule {
  if (!isRecord(value)) {
    throw new YasnoValidationError("Day schedule must be an object");
  }
  const { slots, date, status } = value;
  if (!Array.isArray(slots)) {
    throw new YasnoValidationError("Day slots must be a list");
  }
  if (typeof date !== "string" || Number.isNaN(Date.parse(date))) {
    throw new YasnoValidationError(`Invalid day date: ${String(date)}`);
  }
  if (!isDayStatus(status)) {
    throw new YasnoValidationError(`Unknown day status: ${String(status)}`);
  }
  return { slots: slots.map(parseSlot), date, status };
}

/**
 * Validates one raw unit, mirroring Pydantic's `UnitSchedule`: `days` a list
 * and `updatedOn` a parseable datetime.
 */
export function parseUnitSchedule(value: unknown): UnitSchedule {
  if (!isRecord(value)) {
    throw new YasnoValidationError("Unit schedule must be an object");
  }
  const { days, updatedOn } = value;
  if (!Array.isArray(days)) {
    throw new YasnoValidationError("Unit days must be a list");
  }
  if (typeof updatedOn !== "string" || Number.isNaN(Date.parse(updatedOn))) {
    throw new YasnoValidationError(`Invalid updatedOn: ${String(updatedOn)}`);
  }
  return { days: days.map(parseDaySchedule), updatedOn };
}

/**
 * Validates a raw `{ queue: unit }` mapping the way
 * `SchedulesResponse.model_validate` does, including the
 * keep-only-`Definite`-slots validator.
 */
export function parseSchedulesResponse(
  value: Record<string, unknown>,
): Record<string, UnitSchedule> {
  const root: Record<string, UnitSchedule> = {};
  for (const [queue, unit] of Object.entries(value)) {
    root[queue] = parseUnitSchedule(unit);
  }
  return keepOnlyDefiniteSlots(root);
}
