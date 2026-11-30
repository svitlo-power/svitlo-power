/**
 * Query DTOs mirroring the legacy Python `PagingConfig`, `SortingConfig` and
 * `FilterConfig` semantics.
 *
 * The admin UI must not observe a behaviour change, so these reproduce the
 * legacy rules exactly — including the ones that look like bugs:
 *
 * - `page` is **zero-based**: the legacy repository applies
 *   `$skip: page * page_size`.
 * - `page_size` has **no default and no cap** when paging is supplied; the `10`
 *   fallback only applies when paging is absent entirely.
 * - Text filters are **case-insensitive regex** matches, not equality.
 * - A filter whose `column` is not a field of the model is **silently
 *   dropped**.
 * - Date filters match the **whole calendar day** in the value's own timezone,
 *   not a precise instant.
 */

/** Mirrors `app.models.column_data_type.ColumnDataType`. */
export const COLUMN_DATA_TYPE = {
  Text: 1,
  Number: 2,
  DateTime: 4,
  Boolean: 8,
  Id: 16,
} as const;

export type ColumnDataType =
  (typeof COLUMN_DATA_TYPE)[keyof typeof COLUMN_DATA_TYPE];

/** Mirrors `app.models.paging_config.PagingConfig`. `page` is zero-based. */
export interface PagingConfig {
  page: number;
  pageSize: number;
}

/** Mirrors `app.models.paging_config.PagingInfo`. */
export interface PagingInfo extends PagingConfig {
  total: number;
}

/** Mirrors `app.models.sorting_config.SortingConfig`. */
export interface SortingConfig {
  column: string;
  order: "asc" | "desc";
}

/**
 * A single date, matching the whole day. Mirrors `DateValue`.
 *
 * `offset` keeps the ISO-8601 offset of the wire string (e.g. `+02:00`).
 * A `Date` does not retain it, and the legacy `to_mongo_query` combines the
 * endpoint with `time.min` **in that offset**, so dropping it would make the
 * day boundary depend on where the service runs.
 */
export interface DateValue {
  value: Date;
  offset?: string;
}

/** An inclusive date range. Mirrors `DateRangeValue`. */
export interface DateRangeValue {
  start: Date;
  end: Date;
  startOffset?: string;
  endOffset?: string;
}

interface BaseFilter {
  column: string;
  dataType: ColumnDataType;
}

export interface DateTimeFilter extends BaseFilter {
  dataType: typeof COLUMN_DATA_TYPE.DateTime;
  value: DateValue | DateRangeValue;
}

export interface PrimitiveFilter extends BaseFilter {
  dataType:
    | typeof COLUMN_DATA_TYPE.Boolean
    | typeof COLUMN_DATA_TYPE.Number
    | typeof COLUMN_DATA_TYPE.Text;
  value: boolean | number | string;
}

export interface ObjectIdFilter extends BaseFilter {
  dataType: typeof COLUMN_DATA_TYPE.Id;
  value: string;
}

export type FilterConfig = DateTimeFilter | PrimitiveFilter | ObjectIdFilter;

/** Mirrors `app.repositories.interfaces.base.DataQuery`. */
export interface DataQuery {
  filters?: FilterConfig[] | null;
  sorting?: SortingConfig | null;
  paging?: PagingConfig | null;
}

/** Mirrors `app.models.api.api.PageableResponse`. */
export interface PageableResponse<T> {
  data: T[];
  paging: PagingInfo;
}

/**
 * Page size used when a query carries no paging at all.
 *
 * `BaseReadRepository.get_data` reads `query.paging.page_size if query.paging
 * else 10`, so an unpaginated query still returns at most ten documents. The
 * list routes that are genuinely unpaginated (stations, bots, messages, chats,
 * ext-devices) do not go through this path at all.
 */
export const DEFAULT_PAGE_SIZE = 10;

/** Skip count for a query, matching `$skip: page * page_size`. */
export function skipFor(query: DataQuery): number {
  const paging = query.paging;
  return (paging?.page ?? 0) * (paging?.pageSize ?? DEFAULT_PAGE_SIZE);
}

/** Limit for a query, matching `$limit: page_size` with the `10` fallback. */
export function limitFor(query: DataQuery): number {
  return query.paging?.pageSize ?? DEFAULT_PAGE_SIZE;
}
