import assert from "node:assert/strict";
import { test } from "node:test";
import { Types } from "mongoose";
import {
  buildMatchStage,
  buildQueryPipeline,
  buildSortStage,
  COLUMN_DATA_TYPE,
  DataQuery,
  dayRangeQuery,
  DEFAULT_PAGE_SIZE,
  limitFor,
  resolveLinkId,
  resolveLinkIds,
  skipFor,
} from "@svitlo-power/shared-typescript";

/**
 * Contract tests for the query DTOs.
 *
 * These lock down the legacy `PagingConfig`/`SortingConfig`/`FilterConfig`
 * semantics the admin UI depends on. Each assertion is a behaviour the Python
 * repositories exhibit today; changing one is a user-visible change and must be
 * a deliberate decision, not a refactor accident.
 */

const COLUMNS = ["name", "grid_state", "received_at", "user_id", "enabled"];

test("paging is zero-based and pageSize has no default", () => {
  // `$skip: page * page_size` — page 0 is the first page.
  assert.equal(skipFor({ paging: { page: 0, pageSize: 10 } }), 0);
  assert.equal(skipFor({ paging: { page: 2, pageSize: 25 } }), 50);
  assert.equal(limitFor({ paging: { page: 0, pageSize: 25 } }), 25);
});

test("an absent paging block falls back to page 0 and ten rows", () => {
  // `query.paging.page_size if query.paging else 10`
  assert.equal(skipFor({}), 0);
  assert.equal(limitFor({}), DEFAULT_PAGE_SIZE);
  assert.equal(limitFor({ paging: null }), DEFAULT_PAGE_SIZE);
});

test("sorting maps asc/desc to 1/-1 and is empty without a sort", () => {
  assert.deepEqual(buildSortStage({ column: "name", order: "asc" }), {
    name: 1,
  });
  assert.deepEqual(buildSortStage({ column: "name", order: "desc" }), {
    name: -1,
  });
  assert.deepEqual(buildSortStage(null), {});
  assert.deepEqual(buildSortStage(undefined), {});
});

test("a filter on an unknown column is dropped silently", () => {
  // `field = getattr(self.model, column, None); if not field: continue`
  const match = buildMatchStage(
    [
      { column: "not_a_column", dataType: COLUMN_DATA_TYPE.Text, value: "x" },
      { column: "name", dataType: COLUMN_DATA_TYPE.Text, value: "x" },
    ],
    COLUMNS,
  );
  assert.deepEqual(match, { name: { $regex: "x", $options: "i" } });
});

test("a text filter is a case-insensitive regex, not equality", () => {
  const match = buildMatchStage(
    [{ column: "name", dataType: COLUMN_DATA_TYPE.Text, value: "Kyiv" }],
    COLUMNS,
  );
  assert.deepEqual(match, { name: { $regex: "Kyiv", $options: "i" } });
});

test("a boolean filter is parsed from its string form", () => {
  // `str(value).lower() == "true"`. `str(True)` is `"True"`, so a real boolean
  // round-trips correctly; the *string* `"false"` is truthy, exactly as it is
  // in the legacy repository.
  assert.deepEqual(
    buildMatchStage(
      [
        {
          column: "enabled",
          dataType: COLUMN_DATA_TYPE.Boolean,
          value: "false",
        },
      ],
      COLUMNS,
    ),
    { enabled: false },
  );
  assert.deepEqual(
    buildMatchStage(
      [
        {
          column: "enabled",
          dataType: COLUMN_DATA_TYPE.Boolean,
          value: "true",
        },
      ],
      COLUMNS,
    ),
    { enabled: true },
  );
  assert.deepEqual(
    buildMatchStage(
      [{ column: "enabled", dataType: COLUMN_DATA_TYPE.Boolean, value: true }],
      COLUMNS,
    ),
    { enabled: true },
  );
  assert.deepEqual(
    buildMatchStage(
      [{ column: "enabled", dataType: COLUMN_DATA_TYPE.Boolean, value: 0 }],
      COLUMNS,
    ),
    { enabled: false },
  );
});

test("a numeric filter is compared exactly", () => {
  assert.deepEqual(
    buildMatchStage(
      [{ column: "grid_state", dataType: COLUMN_DATA_TYPE.Number, value: 1 }],
      COLUMNS,
    ),
    { grid_state: 1 },
  );
});

test("an Id filter uses the injected ObjectId factory", () => {
  const id = new Types.ObjectId().toHexString();
  const match = buildMatchStage(
    [{ column: "user_id", dataType: COLUMN_DATA_TYPE.Id, value: id }],
    COLUMNS,
    (hex) => Types.ObjectId.createFromHexString(hex),
  );
  assert.ok(match.user_id instanceof Types.ObjectId);
  assert.equal(String(match.user_id), id);
});

test("an Id filter defaults to the hex string when no factory is injected", () => {
  // The shared builder must not import mongoose or bson at runtime: consumers
  // such as app-back-end install neither. The Node driver casts the hex string
  // when the query runs.
  const id = new Types.ObjectId().toHexString();
  const match = buildMatchStage(
    [{ column: "user_id", dataType: COLUMN_DATA_TYPE.Id, value: id }],
    COLUMNS,
  );
  assert.equal(match.user_id, id);
});

test("a date filter spans whole days, not an instant", () => {
  const start = new Date("2026-03-10T13:45:00.000Z");
  const end = new Date("2026-03-12T09:15:00.000Z");
  const query = dayRangeQuery("received_at", start, end, 0, 0);
  const range = query.received_at as { $gte: Date; $lte: Date };

  // 13:45 expands to 00:00 of the same day; 09:15 expands to 23:59:59.999.
  assert.equal(range.$gte.toISOString(), "2026-03-10T00:00:00.000Z");
  assert.equal(range.$lte.toISOString(), "2026-03-12T23:59:59.999Z");
});

test("a single-value date filter is treated as a one-day range", () => {
  const match = buildMatchStage(
    [
      {
        column: "received_at",
        dataType: COLUMN_DATA_TYPE.DateTime,
        value: {
          value: new Date("2026-03-10T13:45:00.000Z"),
          offset: "+00:00",
        },
      },
    ],
    COLUMNS,
  );
  const range = match.received_at as { $gte: Date; $lte: Date };
  assert.equal(range.$gte.toISOString(), "2026-03-10T00:00:00.000Z");
  assert.equal(range.$lte.toISOString(), "2026-03-10T23:59:59.999Z");
});

test("the pipeline aliases _id to id before matching", () => {
  const pipeline = buildQueryPipeline(
    {
      filters: [
        { column: "name", dataType: COLUMN_DATA_TYPE.Text, value: "a" },
      ],
      sorting: { column: "name", order: "desc" },
    } as DataQuery,
    COLUMNS,
  );

  assert.deepEqual(pipeline[0], { $addFields: { id: "$_id" } });
  assert.deepEqual(pipeline[1], {
    $match: { name: { $regex: "a", $options: "i" } },
  });
  assert.deepEqual(pipeline[2], { $sort: { name: -1 } });
});

test("an empty query produces only the id alias stage", () => {
  assert.deepEqual(buildQueryPipeline({}, COLUMNS), [
    { $addFields: { id: "$_id" } },
  ]);
});

test("reference joins are inserted between match and sort", () => {
  const pipeline = buildQueryPipeline(
    {
      filters: [
        { column: "name", dataType: COLUMN_DATA_TYPE.Text, value: "a" },
      ],
      sorting: { column: "user.name", order: "asc" },
    } as DataQuery,
    COLUMNS,
    [{ $lookup: { from: "users", as: "user" } }],
  );

  assert.deepEqual(pipeline[1], {
    $match: { name: { $regex: "a", $options: "i" } },
  });
  assert.deepEqual(pipeline[2], { $lookup: { from: "users", as: "user" } });
  assert.deepEqual(pipeline[3], { $sort: { "user.name": 1 } });
});

test("Beanie links resolve from every shape the driver produces", () => {
  const id = new Types.ObjectId();
  assert.equal(resolveLinkId(id), id.toHexString());
  assert.equal(resolveLinkId(id.toHexString()), id.toHexString());
  assert.equal(resolveLinkId({ $ref: "bots", $id: id }), id.toHexString());
  assert.equal(resolveLinkId({ oid: id }), id.toHexString());
  assert.equal(resolveLinkId({ _id: id }), id.toHexString());
  assert.equal(resolveLinkId(null), null);
  assert.equal(resolveLinkId("nope"), null);
});

test("link lists drop unresolvable entries instead of failing", () => {
  const first = new Types.ObjectId();
  const second = new Types.ObjectId();
  assert.deepEqual(
    resolveLinkIds([first, "not-an-id", null, { oid: second }]),
    [first.toHexString(), second.toHexString()],
  );
  assert.deepEqual(resolveLinkIds(undefined), []);
});
