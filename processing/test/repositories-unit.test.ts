import assert from "node:assert/strict";
import { test } from "node:test";
import { Types } from "mongoose";
import { BotsRepository } from "../src/database/repositories/bots.repository.js";
import { ChatsRepository } from "../src/database/repositories/chats.repository.js";
import { DashboardRepository } from "../src/database/repositories/dashboard.repository.js";
import { ExtDataRepository } from "../src/database/repositories/ext-data.repository.js";
import { ExtDevicesRepository } from "../src/database/repositories/ext-devices.repository.js";
import { LoginHistoryRepository } from "../src/database/repositories/login-history.repository.js";
import { MessageDeliveriesRepository } from "../src/database/repositories/message-deliveries.repository.js";
import { MessagesRepository } from "../src/database/repositories/messages.repository.js";
import { PushDevicesRepository } from "../src/database/repositories/push-devices.repository.js";
import { PushTopicsRepository } from "../src/database/repositories/push-topics.repository.js";
import { StationConnectionsRepository } from "../src/database/repositories/station-connections.repository.js";
import { StationsDataRepository } from "../src/database/repositories/stations-data.repository.js";
import type { StationDataRecord } from "../src/database/repositories/stations-data.repository.js";
import { UsersRepository } from "../src/database/repositories/users.repository.js";
import { VisitsCounterRepository } from "../src/database/repositories/visits-counter.repository.js";

/**
 * Repository unit tests.
 *
 * These run **without a live MongoDB**: each repository is constructed with a
 * hand-written fake model that records the filter, sort and pipeline it was
 * handed. That is the point of the acceptance criterion — the repositories must
 * be testable in CI without a database — and it also pins the query shape each
 * repository emits, which is what the Python parity depends on.
 */

type Call = {
  filter: Record<string, unknown>;
  options?: unknown;
  /** Set by `findOne`, whose result is a single document rather than a list. */
  single?: boolean;
};

/**
 * Minimal `Model` stand-in.
 *
 * Only the methods the repositories call are implemented; anything else throws,
 * so a repository that starts using an unmocked method fails loudly rather than
 * silently returning `undefined`.
 */
function fakeModel<T extends object = Record<string, unknown>>(
  documents: T[] = [],
  options: {
    leanResult?: unknown;
    aggregateResult?: unknown;
    createError?: unknown;
    /** Rows a read answers with, for the insert-then-read-back path. */
    readDocuments?: unknown;
  } = {},
) {
  const calls: Call[] = [];
  const sorts: unknown[] = [];
  const chain = {
    sort: (sort: unknown) => {
      sorts.push(sort);
      return chain;
    },
    select: () => chain,
    skip: () => chain,
    limit: () => chain,
    lean: () => chain,
    exec: async () => {
      if (options.leanResult !== undefined) return options.leanResult;
      // `findOne` reads a single document, `find` a list, so a stub can answer
      // the insert-then-read-back path without a live database.
      const last = calls[calls.length - 1];
      if (last !== undefined && last.single === true) {
        return (options.readDocuments as T[] | undefined)?.[0] ?? null;
      }
      return (options.readDocuments as T[] | undefined) ?? documents;
    },
  };
  const model = {
    find: (filter: Record<string, unknown>) => {
      calls.push({ filter });
      return chain;
    },
    findOne: (filter: Record<string, unknown>) => {
      calls.push({ filter, single: true });
      return chain;
    },
    findById: (id: unknown) => {
      calls.push({ filter: { _id: id } });
      return chain;
    },
    findByIdAndUpdate: (id: unknown, update: unknown) => {
      calls.push({ filter: { _id: id }, options: update });
      return chain;
    },
    countDocuments: (filter: Record<string, unknown>) => {
      calls.push({ filter });
      return Promise.resolve(documents.length);
    },
    updateOne: (filter: Record<string, unknown>, update: unknown) => {
      calls.push({ filter, options: update });
      return Promise.resolve({ matchedCount: 1, deletedCount: 0 });
    },
    deleteOne: (filter: Record<string, unknown>) => {
      calls.push({ filter });
      return Promise.resolve({ deletedCount: 1 });
    },
    deleteMany: (filter: Record<string, unknown>) => {
      calls.push({ filter });
      return Promise.resolve({ deletedCount: documents.length });
    },
    create: (data: unknown) => {
      calls.push({ filter: {}, options: data });
      const failure = options.createError;
      if (failure !== undefined) {
        return Promise.reject(
          failure instanceof Error
            ? failure
            : Object.assign(new Error("insert failed"), failure),
        );
      }
      return Promise.resolve({
        toObject: () => ({ ...documents[0], ...(data as object) }),
      });
    },
    aggregate: (pipeline: unknown) => {
      calls.push({ filter: {}, options: pipeline });
      return {
        exec: async () => options.aggregateResult ?? options.leanResult ?? [],
      };
    },
  };
  return { model: model as never, calls, sorts };
}

const id = () => new Types.ObjectId();
const oid = (value: Types.ObjectId) => value.toHexString();

test("bots list is not paginated and defaults to enabled-only", async () => {
  const botId = id();
  const { model, calls } = fakeModel([
    { _id: botId, token: "t", enabled: true, hook_enabled: true },
  ]);

  const repository = new BotsRepository(model);
  const all = await repository.getBots(false);
  assert.deepEqual(calls[0].filter, { enabled: true });
  assert.equal(all[0].id, oid(botId));
  assert.equal(all[0].hookEnabled, true);

  await repository.getBots(true);
  assert.deepEqual(calls[1].filter, {});
});

test("a missing bot yields null and hook_enabled defaults to false", async () => {
  const { model } = fakeModel([], { leanResult: null });
  const repository = new BotsRepository(model);

  assert.equal(await repository.getBot(oid(id())), null);
  assert.equal(await repository.getIsHookEnabled(oid(id())), false);
});

test("malformed ids yield null without touching the model", async () => {
  // `findById` with a non-ObjectId string throws a Mongoose CastError; the
  // single-item reads guard with `isObjectId` so the internal surface keeps
  // its "null when absent" contract.
  const { model, calls } = fakeModel([]);
  const bots = new BotsRepository(model);
  assert.equal(await bots.getBot("not-an-id"), null);

  const chats = new ChatsRepository(model, model);
  assert.equal(await chats.getAllowedChat("xyz"), null);
  assert.equal(await chats.getChatRequest("xyz"), null);

  assert.equal(calls.length, 0);
});

test("chats resolve the Beanie bot link from a DBRef", async () => {
  const botId = id();
  const { model } = fakeModel([
    {
      _id: id(),
      chat_id: "42",
      bot: { oid: botId },
      approve_date: new Date("2026-01-01T00:00:00Z"),
    },
  ]);

  const repository = new ChatsRepository(model, model);
  const chats = await repository.getAllowedChats();
  assert.equal(chats[0].botId, oid(botId));
  assert.equal(chats[0].chatId, "42");
});

/**
 * `Building.station` is a Beanie `Link[Station]`, stored as a DBRef
 * (`{ $ref: "stations", $id: ObjectId }`). Querying by the bare ObjectId
 * never matches, so `get_ext_grid_state()` resolved to `false` for every
 * station. The lookup must match the DBRef `$id` (and the live-driver
 * `oid` spelling, plus a bare ObjectId for buildings written that way).
 */
test("the building lookup matches the Beanie station DBRef", async () => {
  const stationId = id();
  const userId = id();
  const { model, calls } = fakeModel([], {
    leanResult: {
      _id: id(),
      station: { $ref: "stations", $id: stationId },
      report_users: [{ $ref: "users", $id: userId }],
    },
  });

  const repository = new DashboardRepository(model, model);
  const building = await repository.getBuildingByStationId(oid(stationId));

  assert.deepEqual(building, { reportUserIds: [oid(userId)] });
  const filter = calls[0].filter as {
    $or?: Record<string, unknown>[];
  };
  assert.ok(Array.isArray(filter.$or), "expected an $or over link spellings");
  const clauses = filter.$or ?? [];
  assert.ok(
    clauses.some((clause) => String(clause["station.$id"]) === oid(stationId)),
    "expected a station.$id clause for the stored DBRef",
  );
  assert.ok(
    clauses.some((clause) => String(clause.station) === oid(stationId)),
    "expected a bare-ObjectId clause for bare-link buildings",
  );
});

test("the building lookup returns null for a non-ObjectId station id", async () => {
  const { model, calls } = fakeModel([]);
  const repository = new DashboardRepository(model, model);

  assert.equal(await repository.getBuildingByStationId("not-an-id"), null);
  assert.equal(calls.length, 0, "no query must be issued for an invalid id");
});

test("an unknown link resolves to null rather than throwing", async () => {
  const { model } = fakeModel([
    {
      _id: id(),
      chat_id: "1",
      bot: "not-an-object-id",
      approve_date: new Date(),
    },
  ]);
  const repository = new ChatsRepository(model, model);
  const chats = await repository.getAllowedChats();
  assert.equal(chats[0].botId, null);
});

test("approve moves the chat into allowed_chats and deletes the request", async () => {
  const botId = id();
  const requestId = id();
  const { model: requestModel, calls } = fakeModel([
    {
      _id: requestId,
      chat_id: "7",
      bot: { oid: botId },
      request_date: new Date(),
    },
  ]);
  const { model: allowedModel, calls: allowedCalls } = fakeModel([]);

  const repository = new ChatsRepository(allowedModel, requestModel);
  await repository.approveChatRequest(oid(requestId));

  // `create` and `deleteOne` both record through `options`/`filter`; the
  // allowed-chat insert carries `approve_date`, the delete carries the id.
  const created = allowedCalls.find(
    (call) =>
      call.options !== undefined &&
      call.options !== null &&
      typeof call.options === "object" &&
      "approve_date" in call.options,
  );
  assert.ok(created, "an allowed chat must be created");
  // `findById` records the raw string; `deleteOne` records the ObjectId the
  // repository passed, which is what proves the request was removed.
  const deleted = calls.some(
    (call) => String(call.filter._id) === oid(requestId),
  );
  assert.equal(deleted, true, "the request must be deleted");
});

test("ext-data stores user_id as an ObjectId so the last-observation read finds it", async () => {
  // `ext_data` is a time-series collection whose `meta_field` is `user_id`.
  // The Python writer inserts a `PydanticObjectId`; storing the hex string
  // instead would make the row invisible to `getLastExtDataByUserId`, which
  // queries by ObjectId, so the tick would keep re-deriving the previous state.
  const userId = id();
  const { model, calls } = fakeModel([]);

  const repository = new ExtDataRepository(model);
  await repository.addExtData(oid(userId), true, new Date());

  const insert = calls.find(
    (call) => call.options && "user_id" in (call.options as object),
  );
  assert.ok(insert, "expected an insert carrying user_id");
  assert.ok(
    (insert?.options as { user_id: unknown }).user_id instanceof Types.ObjectId,
    "user_id must be stored as an ObjectId, not a string",
  );
  assert.equal(
    String((insert?.options as { user_id: Types.ObjectId }).user_id),
    oid(userId),
  );
});

test("ext-data user sorting uses Identity names without a users lookup", async () => {
  const firstUserId = id();
  const secondUserId = id();
  const unknownUserId = id();
  const documents = [
    {
      _id: id(),
      user_id: secondUserId,
      grid_state: true,
      received_at: new Date(),
    },
    {
      _id: id(),
      user_id: firstUserId,
      grid_state: false,
      received_at: new Date(),
    },
    {
      _id: id(),
      user_id: unknownUserId,
      grid_state: true,
      received_at: new Date(),
    },
  ];
  const { model, calls } = fakeModel([], {
    aggregateResult: [
      {
        data: [documents[0]],
        total: [{ count: 2 }],
      },
    ],
  });
  const repository = new ExtDataRepository(model);

  const result = await repository.getExtData(
    {
      paging: { page: 1, pageSize: 1 },
      sorting: { column: "user_id", order: "asc" },
    },
    new Map([
      [oid(firstUserId), "Alice"],
      [oid(secondUserId), "Bob"],
    ]),
  );

  assert.equal(result.paging.total, 2);
  assert.deepEqual(
    result.data.map((record) => record.userId),
    [oid(secondUserId)],
  );
  const pipeline = calls[0].options as Record<string, unknown>[];
  assert.equal(
    pipeline.some((stage) => "$lookup" in stage),
    false,
    "Identity-backed user sorting must not query the legacy users collection",
  );
  assert.ok(
    pipeline.some((stage) => "$set" in stage),
    "Identity name ordering must be computed in MongoDB",
  );
  assert.ok(
    pipeline.some((stage) => "$sort" in stage),
    "Identity name ordering must happen before the paged result is returned",
  );
  const facet = pipeline.find((stage) => "$facet" in stage)?.$facet as
    { data: Record<string, number>[] } | undefined;
  assert.deepEqual(facet?.data, [{ $skip: 1 }, { $limit: 1 }]);
});

test("ext-devices resolve the owner link and are not paginated", async () => {
  const userId = id();
  const { model, calls } = fakeModel([
    {
      _id: id(),
      mac_address: "aa:bb",
      fw_version: "1",
      fs_version: "2",
      uptime: 3,
      updated_at: new Date(),
      user: { $id: userId },
    },
  ]);

  const repository = new ExtDevicesRepository(model);
  const devices = await repository.getAllDevices();
  assert.equal(devices[0].userId, oid(userId));
  // No skip/limit: the legacy route is unpaginated.
  assert.equal(
    calls.some((call) => call.options && "skip" in (call.options as object)),
    false,
  );
});

test("messages default migrated to false and resolve station links", async () => {
  const stationA = id();
  const stationB = id();
  const { model } = fakeModel([
    {
      _id: id(),
      name: "m",
      enabled: true,
      stations: [{ oid: stationA }, { oid: stationB }, "bogus"],
    },
  ]);

  const repository = new MessagesRepository(model);
  const messages = await repository.getMessages(true);
  assert.equal(messages[0].migrated, false);
  assert.deepEqual(messages[0].stationIds, [oid(stationA), oid(stationB)]);
  assert.equal(messages[0].enabled, true);
});

/**
 * `migrated` is the Phase 6.1 delivery gate: the Processing delivers `true`
 * and the legacy `periodic_send` only `false`, so exactly one sender is live
 * for any given message (#227). The filter is what makes that partition
 * possible, so the query shape is pinned here.
 */
test("getMessages filters on migrated when asked", async () => {
  const { model, calls } = fakeModel([{ _id: id(), name: "m", enabled: true }]);
  const repository = new MessagesRepository(model);

  await repository.getMessages(false, false);
  assert.deepEqual(calls[0].filter, { enabled: true, migrated: false });

  await repository.getMessages(true, true);
  assert.deepEqual(calls[1].filter, { migrated: true });

  // Omitting it returns both owners, which is what the admin list wants.
  await repository.getMessages(true);
  assert.deepEqual(calls[2].filter, {});
});

test("push topic queries use $ne on disabled_topics", async () => {
  const { model, calls } = fakeModel([{ token: "tok" }]);
  const repository = new PushDevicesRepository(model);

  await repository.getTopicTokens("outages");
  assert.deepEqual(calls[0].filter, {
    enabled: true,
    disabled_topics: { $ne: "outages" },
  });

  await repository.getEnabledTokens();
  assert.deepEqual(calls[1].filter, { enabled: true });
});

test("push topics are ordered by `order` ascending", async () => {
  const { model, sorts } = fakeModel([
    { _id: id(), key: "k", name: {}, description: {}, enabled: true, order: 0 },
  ]);
  const repository = new PushTopicsRepository(model);

  await repository.getAllTopics();
  assert.deepEqual(sorts[0], { order: 1 });
});

test("setEnabled reports whether a topic matched", async () => {
  const { model } = fakeModel([{ _id: id() }]);
  const repository = new PushTopicsRepository(model);
  assert.equal(await repository.setEnabled("k", false), true);
});

test("station connections are sorted by name and keep ciphertext", async () => {
  const { model, sorts } = fakeModel([
    {
      _id: id(),
      name: "n",
      base_url: "u",
      app_id: "a",
      app_secret: "gAAAAAB",
      email: "e",
      password: "gAAAAAC",
      sync_stations_on_poll: true,
    },
  ]);
  const repository = new StationConnectionsRepository(model);

  const connections = await repository.getConnections();
  assert.deepEqual(sorts[0], { name: 1 });
  // The repository must not decrypt: that is the caller's job, and a mismatch
  // has to raise there rather than yield null here.
  assert.equal(connections[0].appSecret, "gAAAAAB");
  assert.equal(connections[0].syncStationsOnPoll, true);
});

test("login history is newest first", async () => {
  const { model, sorts } = fakeModel([
    { _id: id(), user_id: id(), login_time: new Date(), ip_address: null },
  ]);
  const repository = new LoginHistoryRepository(model);

  await repository.getLoginHistory(oid(id()));
  assert.deepEqual(sorts[0], { login_time: -1 });
});

test("users expose hasApiKey and the stored key for the admin read surface", async () => {
  // Phase 6.0 kept the key out of the domain view. Phase 6.2a (#217) mirrors
  // the legacy admin list, which returns `apiKey` to authenticated admins
  // (the UI displays and copies it), so the record now carries it. The
  // internal surface stays behind the bearer-token guard and the back-end
  // JWT check; `hasApiKey` remains for callers that only need presence.
  const { model } = fakeModel([
    {
      _id: id(),
      name: "admin",
      is_active: true,
      is_reporter: false,
      is_admin: true,
      api_key: "super-secret",
      report_mode: "event",
    },
  ]);
  const repository = new UsersRepository(model);

  const users = await repository.getUsers(false);
  assert.equal(users[0].hasApiKey, true);
  assert.equal(users[0].apiKey, "super-secret");
});

test("visit counters create the document when absent", async () => {
  const { model: totalModel } = fakeModel([], { leanResult: null });
  const { model: dailyModel, calls } = fakeModel([], { leanResult: null });
  const repository = new VisitsCounterRepository(totalModel, dailyModel);

  await repository.increaseDailyVisitsCounter(new Date("2026-03-10T00:00:00Z"));
  const created = calls.find(
    (call) => call.options && "visits_count" in (call.options as object),
  );
  assert.deepEqual(created?.options, {
    date: new Date("2026-03-10T00:00:00Z"),
    visits_count: 1,
  });
});

test("today's stats default to zero when there are no counters", async () => {
  const { model: totalModel } = fakeModel([], { leanResult: null });
  const { model: dailyModel } = fakeModel([], { leanResult: null });
  const repository = new VisitsCounterRepository(totalModel, dailyModel);

  assert.deepEqual(await repository.getTodayStats(), { total: 0, today: 0 });
});

/**
 * The legacy `StationData.to_dict()` keys are the template contract: a message
 * reads `station.current.battery_soc`, and `_add_methods` reads
 * `station_data['current']['station_id']` to bind the request methods. Dropping
 * either `id` or `station_id` leaves the station without `get_average` and the
 * template fails with `TypeError: not a function`.
 */
test("a measurement keeps the legacy snake_case to_dict shape", async () => {
  const stationId = id();
  const measurementId = id();
  const { model: stationModel } = fakeModel([{ _id: stationId }]);
  const { model: dataModel } = fakeModel([
    {
      _id: measurementId,
      station_id: stationId,
      battery_power: 190,
      battery_soc: 100,
      charge_power: null,
      code: "1000000",
      consumption_power: 1823,
      discharge_power: 190,
      generation_power: 0,
      grid_power: null,
      irradiate_intensity: null,
      last_update_time: new Date("2026-12-03T18:47:10Z"),
      msg: "success",
      purchase_power: null,
      request_id: "15016c3d1110846c",
      wire_power: 1826,
    },
  ]);

  const repository = new StationsDataRepository(
    dataModel,
    dataModel,
    stationModel,
  );
  const tuple = await repository.getStationDataTuple(61184285, "UTC");
  const current = tuple?.current as StationDataRecord | undefined;

  // The two ids the request binding depends on must survive the mapping.
  assert.equal(current?.id, oid(measurementId));
  assert.equal(current?.station_id, oid(stationId));
  // And the rest of the legacy envelope, unchanged.
  assert.equal(current?.battery_soc, 100);
  assert.equal(current?.discharge_power, 190);
  assert.equal(current?.charge_power, null);
  assert.equal(current?.grid_power, null);
  assert.equal(current?.wire_power, 1826);
  assert.equal(current?.request_id, "15016c3d1110846c");
  // `last_update_time` is rendered in the message timezone with its offset.
  assert.equal(current?.last_update_time, "2026-12-03T18:47:10.000+00:00");
  assert.deepEqual(Object.keys(current ?? {}).sort(), [
    "battery_power",
    "battery_soc",
    "charge_power",
    "code",
    "consumption_power",
    "discharge_power",
    "generation_power",
    "grid_power",
    "id",
    "irradiate_intensity",
    "last_update_time",
    "msg",
    "purchase_power",
    "request_id",
    "station_id",
    "wire_power",
  ]);
});

test("the summary view exposes the camel-case fields internal callers use", async () => {
  const stationId = id();
  const { model: dataModel } = fakeModel([], {
    leanResult: {
      _id: id(),
      station_id: stationId,
      battery_soc: 55,
      discharge_power: 120,
      charge_power: null,
      last_update_time: new Date("2026-12-03T18:47:10Z"),
    },
  });
  const { model: stationModel } = fakeModel([]);

  const repository = new StationsDataRepository(
    dataModel,
    dataModel,
    stationModel,
  );
  const summary = await repository.getLastStationData(oid(stationId));

  assert.equal(summary?.batterySoc, 55);
  assert.equal(summary?.dischargePower, 120);
  assert.equal(summary?.chargePower, null);
  assert.equal(
    (summary as { battery_soc?: unknown } | null)?.battery_soc,
    undefined,
  );
});

/**
 * `message_deliveries` is the idempotency ledger: the unique `delivery_id`
 * index — owned by the Python back-end — is what makes a retry a duplicate
 * rather than a second send, and it survives a Redis flush (#227). The claim
 * path is therefore the part worth pinning.
 */
test("a claim inserts a pending row and reports it", async () => {
  const messageId = id();
  const scheduledAt = new Date("2026-12-04T19:00:00Z");
  const { model, calls } = fakeModel([{ _id: id() }]);
  const repository = new MessageDeliveriesRepository(model);

  const result = await repository.claim({
    deliveryId: "0123456789abcdef",
    messageId: oid(messageId),
    channelId: "42",
    scheduledAt,
  });

  assert.equal(result.claimed, true);
  assert.equal(result.delivery.deliveryId, "0123456789abcdef");
  assert.equal(result.delivery.messageId, oid(messageId));
  assert.equal(result.delivery.status, "pending");
  // `message_id` is a bare ObjectId on the Python side, never a `Link`.
  assert.equal(
    (calls[0].options as Record<string, unknown>).delivery_id,
    "0123456789abcdef",
  );
  assert.equal((calls[0].options as Record<string, unknown>).status, "pending");
});

test("a duplicate key is a claim that already exists, not a failure", async () => {
  const messageId = id();
  // `claim` inserts and then reads the row back through the same model, so the
  // fake answers the insert with a duplicate key and the read with the row the
  // first attempt created.
  const { model } = fakeModel([], {
    readDocuments: [
      {
        _id: id(),
        delivery_id: "0123456789abcdef",
        status: "sent",
        attempts: 0,
      },
    ],
    createError: { code: 11000, message: "E11000 duplicate key" },
  });
  const repository = new MessageDeliveriesRepository(model);

  const result = await repository.claim({
    deliveryId: "0123456789abcdef",
    messageId: oid(messageId),
    channelId: "42",
    scheduledAt: new Date("2026-12-04T19:00:00Z"),
  });

  assert.equal(result.claimed, false);
  assert.equal(result.delivery.deliveryId, "0123456789abcdef");
});

test("a failed row is re-opened so the next tick retries it", async () => {
  // A `failed` row is not terminal: the unique index stays the only guarantee,
  // and the row is flipped back to `pending` so a transient channel outage
  // cannot silently drop a message (#227).
  const messageId = id();
  const { model, calls } = fakeModel([], {
    readDocuments: [
      {
        _id: id(),
        delivery_id: "0123456789abcdef",
        status: "failed",
        error: "telegram 502",
        attempts: 1,
      },
    ],
    createError: { code: 11000, message: "E11000 duplicate key" },
  });
  const repository = new MessageDeliveriesRepository(model);

  const result = await repository.claim({
    deliveryId: "0123456789abcdef",
    messageId: oid(messageId),
    channelId: "42",
    scheduledAt: new Date("2026-12-04T19:00:00Z"),
  });

  assert.equal(result.claimed, true);
  assert.equal(
    (result as { retried?: boolean }).retried,
    true,
    "a re-opened row must be reported as a retry",
  );
  assert.equal(result.delivery.status, "pending");
  assert.equal(result.delivery.error, null);
  assert.equal(result.delivery.attempts, 1);
  // The re-open is an update, not a second insert: the unique index is the
  // whole idempotency guarantee. `calls` is insert, read-back, re-open.
  const reopen = calls[calls.length - 1];
  assert.deepEqual(reopen.filter, { delivery_id: "0123456789abcdef" });
  assert.deepEqual(reopen.options, {
    $set: { status: "pending", error: null },
  });
});

test("a non-duplicate insert failure propagates", async () => {
  const { model } = fakeModel([], {
    createError: new Error("connection reset"),
  });
  const repository = new MessageDeliveriesRepository(model);

  await assert.rejects(
    repository.claim({
      deliveryId: "0123456789abcdef",
      messageId: oid(id()),
      channelId: null,
      scheduledAt: new Date("2026-12-04T19:00:00Z"),
    }),
    /connection reset/,
  );
});

test("a duplicate whose row cannot be read still fails", async () => {
  // Reporting `claimed: false` here would answer "duplicate" for a delivery
  // that cannot be shown to exist.
  const { model } = fakeModel([], {
    readDocuments: [],
    createError: { code: 11000 },
  });
  const repository = new MessageDeliveriesRepository(model);

  await assert.rejects(
    repository.claim({
      deliveryId: "0123456789abcdef",
      messageId: oid(id()),
      channelId: null,
      scheduledAt: new Date("2026-12-04T19:00:00Z"),
    }),
  );
});

test("markSent and markFailed target the delivery id", async () => {
  const { model, calls } = fakeModel([{ _id: id() }]);
  const repository = new MessageDeliveriesRepository(model);
  const sentAt = new Date("2026-12-04T19:00:05Z");

  await repository.markSent("0123456789abcdef", sentAt);
  assert.deepEqual(calls[0].filter, { delivery_id: "0123456789abcdef" });
  assert.deepEqual(calls[0].options, {
    $set: { status: "sent", sent_at: sentAt, error: null },
  });

  await repository.markFailed("0123456789abcdef", "telegram 502");
  assert.deepEqual(calls[1].options, {
    $set: { status: "failed", error: "telegram 502" },
    // The counter is what bounds a retry, so a permanently rejected message is
    // not attempted on every tick forever.
    $inc: { attempts: 1 },
  });
});
