import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AllowedChatSchemaClass,
  BeanieLink,
  BotSchemaClass,
  BuildingSchemaClass,
  ChatRequestSchemaClass,
  ExtDataSchemaClass,
  ExtDeviceSchemaClass,
  LoginHistorySchemaClass,
  MessageSchemaClass,
  ObjectIdRef,
  PushDeviceSchemaClass,
  StationDataSchemaClass,
  StationSchemaClass,
  UserSchemaClass,
} from "../src/schemas/index.js";

/**
 * Compile-time pins for the relation types.
 *
 * `relations.test.ts` checks the *set* of relations against the Python models.
 * This file checks the *shape*: each field must carry its target collection, so
 * a relation cannot silently degrade to `unknown` (which would accept anything
 * and defeat the point of declaring it).
 *
 * The assertions are type-level; the runtime `assert`s only exist so the file is
 * a real test module.
 */

/** A `Link` to `T` in `Collection`, absent, or null. */
type Link<T, C extends string> = BeanieLink<T, C> | null | undefined;

test("Link fields carry their target collection", () => {
  // Each annotation fails to compile if the field is `unknown`, because
  // `unknown` is not assignable to a specific link type.
  const allowedChatBot: Link<BotSchemaClass, "bots"> =
    null as unknown as AllowedChatSchemaClass["bot"];
  const chatRequestBot: Link<BotSchemaClass, "bots"> =
    null as unknown as ChatRequestSchemaClass["bot"];
  const messageBot: Link<BotSchemaClass, "bots"> =
    null as unknown as MessageSchemaClass["bot"];
  const extDeviceUser: Link<UserSchemaClass, "users"> =
    null as unknown as ExtDeviceSchemaClass["user"];
  const buildingStation: Link<StationSchemaClass, "stations"> =
    null as unknown as BuildingSchemaClass["station"];

  assert.equal(allowedChatBot, null);
  assert.equal(chatRequestBot, null);
  assert.equal(messageBot, null);
  assert.equal(extDeviceUser, null);
  assert.equal(buildingStation, null);
});

test("Link list fields carry their target collection", () => {
  const reportUsers: BeanieLink<UserSchemaClass, "users">[] =
    null as unknown as BuildingSchemaClass["report_users"];
  const stations: BeanieLink<StationSchemaClass, "stations">[] =
    null as unknown as MessageSchemaClass["stations"];

  assert.equal(reportUsers, null);
  assert.equal(stations, null);
});

test("PydanticObjectId fields are plain ids, not links", () => {
  // An ObjectId ref accepts a string; a link would not, so these assignments
  // fail to compile if a field is re-typed as a link.
  const hex = "6b0ddf86da21f39e999c9ac5";
  const extDataUser: ObjectIdRef = hex satisfies ExtDataSchemaClass["user_id"];
  const loginUser: ObjectIdRef =
    hex satisfies LoginHistorySchemaClass["user_id"];
  const stationId: ObjectIdRef =
    hex satisfies StationDataSchemaClass["station_id"];
  const buildings: ObjectIdRef[] = [
    hex,
  ] satisfies PushDeviceSchemaClass["buildings"];

  assert.equal(extDataUser, hex);
  assert.equal(loginUser, hex);
  assert.equal(stationId, hex);
  assert.deepEqual(buildings, [hex]);
});
