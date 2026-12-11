import {
  COLUMN_DATA_TYPE,
  offsetMinutesOf,
  type DataQuery,
  type FilterConfig,
} from "@svitlo-power/shared-typescript";
import type { ExtDataQueryDto } from "./admin-read.dto.js";
import type { FilterConfigDto } from "./internal-api.dto.js";

/**
 * Converts the wire `ExtDataQueryDto` into the shared `DataQuery` the
 * repository pipeline builder consumes.
 *
 * Date filter values arrive as ISO strings (or `"start,end"` ranges, as the
 * legacy `DateTimeFilter` validator also accepts). They are parsed here with
 * their UTC offset preserved, because the day-boundary computation needs the
 * offset the sender used — a `Date` alone cannot supply it.
 */
export function toDataQuery(query: ExtDataQueryDto): DataQuery {
  return {
    paging: query.paging
      ? { page: query.paging.page, pageSize: query.paging.pageSize }
      : null,
    sorting: query.sorting
      ? { column: query.sorting.column, order: query.sorting.order }
      : null,
    filters: (query.filters ?? []).map(toFilter),
  };
}

function toFilter(filter: FilterConfigDto): FilterConfig {
  const base = { column: filter.column, dataType: filter.dataType };

  if (filter.dataType === COLUMN_DATA_TYPE.DateTime) {
    return {
      ...base,
      dataType: COLUMN_DATA_TYPE.DateTime,
      value: toDateValue(filter.value),
    };
  }
  if (filter.dataType === COLUMN_DATA_TYPE.Id) {
    return {
      ...base,
      dataType: COLUMN_DATA_TYPE.Id,
      value: String(filter.value),
    };
  }
  return {
    ...base,
    dataType: filter.dataType as
      | typeof COLUMN_DATA_TYPE.Text
      | typeof COLUMN_DATA_TYPE.Number
      | typeof COLUMN_DATA_TYPE.Boolean,
    value: filter.value as boolean | number | string,
  };
}

function toDateValue(value: unknown) {
  if (typeof value === "string") {
    if (value.includes(",")) {
      const [startRaw, endRaw] = value.split(",").map((part) => part.trim());
      return {
        start: parseDate(startRaw),
        end: parseDate(endRaw),
        startOffset: offsetOf(startRaw),
        endOffset: offsetOf(endRaw),
      };
    }
    return { value: parseDate(value), offset: offsetOf(value) };
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if ("start" in record && "end" in record) {
      const startRaw = String(record.start);
      const endRaw = String(record.end);
      return {
        start: parseDate(startRaw),
        end: parseDate(endRaw),
        startOffset: offsetOf(startRaw),
        endOffset: offsetOf(endRaw),
      };
    }
    if ("value" in record) {
      const raw = String(record.value);
      return { value: parseDate(raw), offset: offsetOf(raw) };
    }
  }
  throw new Error("Invalid DateTime filter value");
}

function parseDate(raw: string): Date {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid datetime: ${raw}`);
  }
  return date;
}

function offsetOf(raw: string): string | undefined {
  return offsetMinutesOf(raw) === 0 && !/[+-]\d{2}:\d{2}$/.test(raw)
    ? undefined
    : raw.slice(-6);
}
