import { isObjectId } from "./object-id.js";
import {
  COLUMN_DATA_TYPE,
  DataQuery,
  FilterConfig,
  SortingConfig,
} from "./query.js";
import type { PipelineStage } from "mongoose";

/**
 * Builds the value a `$match` stage compares an `Id` filter against.
 *
 * The legacy repository builds a `PydanticObjectId`, which the Node driver
 * compares correctly against a stored `ObjectId`. This module is exported from
 * the package root, so it must not import `mongoose` or `bson` at runtime:
 * both are *optional* peers of this package, and a consumer such as
 * `app-back-end` installs neither. Passing the 24-char hex string works
 * because the Node driver casts it to an `ObjectId` when the query runs, and a
 * caller that needs a real instance can inject `Types.ObjectId.createFromHexString`.
 */
export type ObjectIdFactory = (hex: string) => unknown;

const defaultObjectIdFactory: ObjectIdFactory = (hex) => hex;

/**
 * Builds the MongoDB stages for a {@link DataQuery}.
 *
 * This is the TypeScript port of `FilterableRepository`, `SortableRepository`
 * and `PageableRepository` from `back-end/app/repositories/implementations/
 * base.py`. The legacy behaviour is reproduced verbatim, including the parts
 * that are surprising:
 *
 * - an unknown `column` is dropped silently (`if not field: continue`);
 * - a text filter is a case-insensitive **regex**, so `%` and `_` are not
 *   wildcards but regex metacharacters are;
 * - a boolean filter is parsed from its **string** form, so the string
 *   `"false"` is `true`;
 * - a date filter spans the whole calendar day in the value's own timezone.
 *
 * `allowedColumns` plays the role of `getattr(self.model, column)`: pass the
 * model's field names and anything else is ignored.
 */
export function buildMatchStage(
  filters: FilterConfig[] | null | undefined,
  allowedColumns: ReadonlySet<string> | readonly string[],
  toObjectId: ObjectIdFactory = defaultObjectIdFactory,
): Record<string, unknown> {
  const allowed =
    allowedColumns instanceof Set
      ? allowedColumns
      : new Set<string>(allowedColumns);
  const match: Record<string, unknown> = {};

  for (const filter of filters ?? []) {
    if (!allowed.has(filter.column)) continue;

    const value = filter.value;

    if (filter.dataType === COLUMN_DATA_TYPE.DateTime && isDateRange(value)) {
      Object.assign(
        match,
        dayRangeQuery(
          filter.column,
          value.start,
          value.end,
          offsetMinutesOf(value.startOffset),
          offsetMinutesOf(value.endOffset),
        ),
      );
      continue;
    }
    if (filter.dataType === COLUMN_DATA_TYPE.DateTime && isDateValue(value)) {
      const offset = offsetMinutesOf(value.offset);
      Object.assign(
        match,
        dayRangeQuery(filter.column, value.value, value.value, offset, offset),
      );
      continue;
    }

    switch (filter.dataType) {
      case COLUMN_DATA_TYPE.Text:
        match[filter.column] = {
          $regex: String(value),
          $options: "i",
        };
        break;
      case COLUMN_DATA_TYPE.Number:
        match[filter.column] = value;
        break;
      case COLUMN_DATA_TYPE.Boolean:
        // Python `str(value).lower() == "true"`. `str(True)` is `"True"`, so a
        // real boolean round-trips; the string `"false"` is truthy, exactly as
        // it is in the legacy repository.
        match[filter.column] = String(value).toLowerCase() === "true";
        break;
      case COLUMN_DATA_TYPE.Id:
        match[filter.column] = isObjectId(String(value))
          ? toObjectId(String(value))
          : value;
        break;
      default:
        break;
    }
  }

  return match;
}

/**
 * Sort stage for a query, or `{}` when no sorting was supplied.
 *
 * `1` is ascending and `-1` descending, matching `pymongo.ASCENDING`/
 * `DESCENDING`.
 */
export function buildSortStage(
  sorting: SortingConfig | null | undefined,
): Record<string, 1 | -1> {
  if (!sorting) return {};
  return { [sorting.column]: sorting.order === "asc" ? 1 : -1 };
}

/**
 * `$addFields: { id: "$_id" }` — the legacy pipeline aliases `_id` to `id`
 * before any `$lookup`, so joined documents keep the same shape.
 */
export function buildIdAliasStage(): PipelineStage {
  return { $addFields: { id: "$_id" } };
}

/**
 * Inclusive day-bounded range, matching `DateValue.to_mongo_query` /
 * `DateRangeValue.to_mongo_query`.
 *
 * Python combines each endpoint with `time.min`/`time.max` **in the endpoint's
 * own timezone**, so the boundary is that timezone's midnight, not UTC
 * midnight. A `Z`-suffixed value therefore yields a UTC day, while
 * `2026-03-10T00:00:00+02:00` yields `2026-03-09T22:00:00Z`.
 */
export function dayRangeQuery(
  field: string,
  start: Date,
  end: Date,
  startOffsetMinutes = 0,
  endOffsetMinutes = startOffsetMinutes,
): Record<string, Record<string, Date>> {
  return {
    [field]: {
      $gte: dayBounds(start, startOffsetMinutes).start,
      $lte: dayBounds(end, endOffsetMinutes).end,
    },
  };
}

/**
 * Midnight-to-midnight bounds for `value` in **its own** timezone.
 *
 * Python combines each endpoint with `time.min`/`time.max` using
 * `tzinfo=value.tzinfo`, so the boundary is that timezone's midnight rather
 * than UTC midnight: a `Z`-suffixed value yields a UTC day, while
 * `2026-03-10T00:00:00+02:00` yields `2026-03-09T22:00:00Z`.
 *
 * A `Date` does not retain the offset it was parsed from, and the offset
 * cannot be recovered from the `Date` alone: `getTimezoneOffset()` reports the
 * *host's* offset, which would make the result depend on where the service
 * runs. So the offset is captured from the raw wire string by the caller and
 * passed in; `0` is the UTC default.
 */
function dayBounds(
  value: Date,
  offsetMinutes: number,
): { start: Date; end: Date } {
  const shifted = new Date(value.getTime() - offsetMinutes * 60_000);
  const start = new Date(shifted);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(shifted);
  end.setUTCHours(23, 59, 59, 999);
  return {
    start: new Date(start.getTime() + offsetMinutes * 60_000),
    end: new Date(end.getTime() + offsetMinutes * 60_000),
  };
}

function isDateValue(
  value: unknown,
): value is { value: Date; offset?: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    (value as { value: unknown }).value instanceof Date
  );
}

/**
 * Offset of an ISO-8601 string in minutes east of UTC, or `0` when absent.
 *
 * `Date` alone cannot supply this, so callers that parse a wire string keep the
 * original text alongside the `Date`.
 */
export function offsetMinutesOf(value: string | undefined): number {
  if (!value) return 0;
  const match = /([+-])(\d{2}):(\d{2})$/.exec(value);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "+" ? minutes : -minutes;
}

function isDateRange(value: unknown): value is {
  start: Date;
  end: Date;
  startOffset?: string;
  endOffset?: string;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "start" in value &&
    "end" in value &&
    (value as { start: unknown }).start instanceof Date &&
    (value as { end: unknown }).end instanceof Date
  );
}

/**
 * Full aggregation pipeline for a query: id alias, match, caller-supplied
 * joins, sort.
 *
 * `referenceJoins` is where a repository adds its `$lookup`/`$unwind` stages
 * (only `ExtDataRepository` does today, for sorting by `user_id`).
 */
export function buildQueryPipeline(
  query: DataQuery,
  allowedColumns: ReadonlySet<string> | readonly string[],
  referenceJoins: PipelineStage[] = [],
  toObjectId: ObjectIdFactory = defaultObjectIdFactory,
): PipelineStage[] {
  const pipeline: PipelineStage[] = [buildIdAliasStage()];

  const match = buildMatchStage(query.filters, allowedColumns, toObjectId);
  if (Object.keys(match).length > 0) {
    pipeline.push({ $match: match });
  }

  pipeline.push(...referenceJoins);

  const sort = buildSortStage(query.sorting);
  if (Object.keys(sort).length > 0) {
    pipeline.push({ $sort: sort });
  }

  return pipeline;
}
