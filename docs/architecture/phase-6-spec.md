# Phase 6 Spec: Move Remaining Processing Capabilities

## Objective

Move each remaining capability from the Python `back-end` into the NestJS
`processing` service, one at a time, with explicit single-owner cutover and
rollback.

## Language and runtime

Processing is NestJS/TypeScript. Every capability in this phase is implemented
in TypeScript inside `processing/`; nothing new is written in Python. The Python
back-end keeps running the legacy implementation of a capability until that
capability's cutover, and its code is only deleted in Phase 9.

This changes three things relative to the original draft of this spec:

| Original (Python-era)                               | Refined (NestJS)                                                                                                                         |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Message generator "extracted into a shared library" | Generator logic is **ported** to TypeScript in `processing/`; Python `app/services/message_generator` stays as the rollback path         |
| Jinja2 templates rendered in Python                 | Templates render in TypeScript. Parity is proven by shadow comparison, not by sharing a runtime                                          |
| Contracts described in prose / FastAPI `detail`     | Contracts are NestJS DTOs plus a published OpenAPI document under `processing/contracts/`, following the `internal-app-api.md` precedent |

`shared/typescript` holds only framework-independent code (schemas, contracts,
clients). Nest modules, guards and controllers stay in `processing/`.

## Service-to-service authentication

Phase 6 uses the existing shared bearer token: every `/internal/**` route on
Processing is guarded by `InternalTokenGuard` and requires
`Authorization: Bearer $INTERNAL_API_TOKEN`, the same secret `app-back-end`
already uses for the internal app API. The token is mandatory — an unconfigured
token fails closed with `401`, never open.

The mTLS + delegated-user-token model in the original draft depends on the
Phase 7 Identity Service (#189), which is not delivered yet. Phase 6 therefore
does not introduce mTLS, and admin authorization is enforced by the back-end
(the only caller) plus the audit log. Revisit delegated user tokens in Phase 7;
until then the audit log records the acting admin from the back-end's JWT
claims, and Processing records the service identity.

## Capabilities & Order

| #   | Capability                                         | Source (Legacy)      | Target (Processing)                 | Cutover Type                 |
| --- | -------------------------------------------------- | -------------------- | ---------------------------------- | ---------------------------- |
| 0   | Shared foundation (schemas, repositories, OpenAPI) | —                    | `processing` + `shared/typescript` | Prerequisite                 |
| 1   | Message Preview                                    | `back-end` (admin)   | Processing HTTP API                 | Proxy → Direct               |
| 2a  | Admin Domain Queries                               | `back-end` (MongoDB) | Processing HTTP API                 | Proxy → Direct               |
| 2b  | Admin Domain Mutations                             | `back-end` (MongoDB) | Processing HTTP API                 | Proxy → Direct               |
| 2c  | Remove transitional refresh pub/sub                | `back-end` publisher | —                                  | Deletion                     |
| 3a  | Deye Polling                                       | `back-end` scheduler | Processing scheduler                | Lease transfer               |
| 3b  | Station Sync & Outage Schedule Fetch               | `back-end` scheduler | Processing scheduler                | Lease transfer               |
| 4   | Cleanup/Retention Jobs                             | `back-end` scheduler | Processing scheduler                | Lease transfer               |
| 5   | Ping Check (ext-device)                            | `back-end` scheduler | Processing scheduler                | Lease transfer               |
| 6   | Message Delivery (Telegram + FCM)                  | `back-end` scheduler | Processing scheduler                | Lease transfer + idempotency |
| 7   | Grid Reporter (separate service)                   | `grid-reporter`      | Processing or keep separate         | Evaluate                     |

## Capability 0: Shared Foundation

Prerequisite for every other capability. Delivered once, not per capability.

1. **Mongoose schemas** for every collection Phase 6 touches that is not already
   in `shared/typescript/src/schemas`: `Bot`, `AllowedChat`, `ChatRequest`,
   `Message`, `ExtDevice`, `PushDevice`, `PushTopic`, `StationConnection`,
   `LoginHistory`, `VisitCounter`. Beanie `Link` fields keep the same
   `resolveLinkId` handling already used by `DashboardRepository`.
2. **Repositories** under `processing/src/database/repositories`, mirroring the
   Python `app/repositories` and `shared/python/shared/repositories`
   interfaces. `autoIndex`/`autoCreate` stay off; index ownership stays with
   the Python back-end until Phase 9.
3. **OpenAPI contract** for the `/internal/v1/**` surface, published as
   `processing/contracts/processing-api.v1.openapi.json`, with a contract test
   that fails on drift (same pattern as `back-end/contracts`).
4. **Pagination, sorting and filter DTOs** matching the legacy
   `PagingConfig`/`SortingConfig`/`FilterConfig` semantics, so the admin UI
   cannot observe a behaviour change.
5. **Feature-flag parity**: `FEATURE_MESSAGE_PREVIEW_PROCESSING`,
   `FEATURE_ADMIN_CRUD_PROCESSING`, `FEATURE_DEYE_POLLING_PROCESSING`,
   `FEATURE_CLEANUP_PROCESSING`, `FEATURE_MESSAGE_DELIVERY_PROCESSING` already
   exist in `shared/python/shared/features`. 6.5 adds
   `FEATURE_PING_CHECK_PROCESSING`; 6.3b adds
   `FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING` for the Yasno fetch, separate
   from admin CRUD so it can cut over independently. Processing reads the
   same variables so both sides agree on who owns a capability.

   All services read the **same shared `.env`**, so a flag is a single
   deployment-wide value; there is no per-service override. The polarity is
   not uniform, and Processing must match the Python side exactly:

   | Flag | Legacy job | Legacy runs when | Processing runs when |
   | --- | --- | --- | --- |
   | `FEATURE_DEYE_POLLING_PROCESSING` | `check_deye_status`, `sync_deye_stations` | flag **off** | flag **on** |
   | `FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING` | `update_outages_schedule` | flag **off** (or unset) | flag **on** |
   | `FEATURE_CLEANUP_PROCESSING` | `delete_old_data` | flag **on** (inverted) | flag **off** |
   | `FEATURE_MESSAGE_DELIVERY_PROCESSING` | `periodic_send_message` | flag **on** (inverted) | flag **off** |
   | `FEATURE_MESSAGE_PREVIEW_PROCESSING` | none (preview is request-driven) | n/a | proxy route only |

   The two inverted gates are corrected in Python as part of 6.4 and 6.6 (see
   the per-capability migration steps); until that correction lands, "flag off"
   does **not** restore the legacy cleanup or delivery job. `ping_check` has no
   flag check at all today — 6.5 adds it.

### Exit Gate

- Contract test green in CI for both the DTOs and the published OpenAPI file.
- Repository unit tests run without a live MongoDB.
- No production behaviour change; nothing is cut over.

---

## Capability 1: Message Preview

### Current Flow

```
Admin UI → back-end → Message Generator (Python) → Preview Response
```

### Target Flow

```
Admin UI → back-end → Processing POST /internal/v1/messages/preview → Preview Response
```

### Processing API Contract (Mirrors the existing `POST /api/messages/getPreview`)

The preview endpoint is a 1:1 port of the legacy route in
`back-end/app/routes/messages.py` and the DTOs in
`back-end/app/models/api/messages.py`. Field names, aliases and the
`success`/`message` envelope must not change: the admin UI and the shadow
comparison both depend on them.

**Endpoint**: `POST /internal/v1/messages/preview`
**Auth**: `Authorization: Bearer $INTERNAL_API_TOKEN` (see above)
**Request** (`MessagePreviewRequest`):

```json
{
  "id": "6710f0c2a1b2c3d4e5f60718",
  "name": "Outage alert",
  "messageTemplate": "Dear customer, ...",
  "timeoutTemplate": "3600",
  "shouldSendTemplate": "True",
  "templateMacros": "{% macro ... %}",
  "stations": ["6710f0c2a1b2c3d4e5f60719"],
  "language": "uk"
}
```

`id` is optional and only supplies `last_sent_time` for the preview; a draft is
never persisted. `shouldSendTemplate` and `templateMacros` are optional.

**Response** (`MessagePreviewResponse`):

```json
{
  "success": true,
  "message": "Dear customer, ...",
  "shouldSend": true,
  "timeout": 3600,
  "nextSendTime": "2026-10-27T10:00:00Z",
  "data": {}
}
```

`data` is the collected template-request payload the legacy generator returns
when `include_data` is set; it is `null` when nothing was collected. A rendering
failure is an error response, never `success: false` — the legacy route raises
`500` with the captured generator output as `detail`.

### Migration Steps

1. **Port the generator** into `processing/src/messages/generator/` — the
   `TemplateMethod` variants (`AverageRequest`, `AverageAllRequest`,
   `AverageMinutesRequest`, `AssumedStateRequest`,
   `EstimateDischargeTimeRequest`, `GetExtGridStateRequest`), the timezone
   handling and the station-data population all have to behave identically.
   Port the unit tests from `back-end/tests` alongside the code.
2. **Add Processing endpoint** `POST /internal/v1/messages/preview` with DTOs.
3. **Add contract tests** (request/response schema, preview vs delivery parity).
4. **Back-end**: Add proxy route → Processing, feature flag
   `FEATURE_MESSAGE_PREVIEW_PROCESSING` (the shared flag; there is no separate
   `FEATURE_MESSAGE_PREVIEW_PROCESSING` variable).
5. **Shadow mode**: Call both, compare responses, log mismatches.
6. **Cutover**: Enable flag, verify parity.
7. **Rollback**: Disable flag, legacy generator serves.

### Exit Gate

- Contract tests pass
- Shadow parity ≥ 99.9% (24h)
- Preview shares generation code with delivery (verified by code review)
- Preview cannot send/queue/persist (verified by test)

---

## Capability 2: Admin Domain CRUD & Queries

Split into 2a (reads) and 2b (mutations) so the read path — which the admin UI
uses constantly — can be cut over and observed before any write moves.

### Current Flow

```
Admin UI → back-end → MongoDB (direct) → Response
```

### Target Flow

```
Admin UI → back-end → Processing HTTP API → MongoDB → Response
```

### Processing API Contracts (Versioned, OpenAPI)

#### Buildings

| Operation | Endpoint                             | Description           |
| --------- | ------------------------------------ | --------------------- |
| List      | `GET /internal/v1/buildings`         | Paginated, filterable |
| Get       | `GET /internal/v1/buildings/{id}`    | Single building       |
| Create    | `POST /internal/v1/buildings`        | Admin only            |
| Update    | `PATCH /internal/v1/buildings/{id}`  | Admin only            |
| Delete    | `DELETE /internal/v1/buildings/{id}` | Admin only            |

Legacy paths are `GET/POST/PUT/DELETE /api/dashboard/buildings[...]`.

#### Stations (Deye devices)

| Operation | Endpoint                               | Description       |
| --------- | -------------------------------------- | ----------------- |
| List      | `GET /internal/v1/stations`            | All stations, `order`-sorted; legacy `POST /api/stations/stations` is **not paginated** |
| Get       | `GET /internal/v1/stations/{id}`       | Single station (no legacy single-station route; derived) |
| Update    | `PATCH /internal/v1/stations/{id}`     | Admin only; legacy `PUT /api/stations/save` |

> **Note**: `POST /internal/v1/stations/{id}/sync` is **not** part of 2a/2b —
> on-demand sync is added in 6.3b together with the ported Deye client.

#### Outage Schedules

| Operation     | Endpoint                                                | Description |
| ------------- | ------------------------------------------------------- | ----------- |
| Regions       | `GET /internal/v1/outage-schedules/regions`             | Live Yasno fetch |
| Providers     | `GET /internal/v1/outage-schedules/providers/{region}`  | Live Yasno fetch |
| Queues        | `GET /internal/v1/outage-schedules/queues/{region}/{dso}` | Live Yasno fetch |
| Schedule      | `GET /internal/v1/outage-schedules/schedule/{queue}`    | Read the Redis `outages_schedule` hash |
| **No CRUD**   | —                                                       | Schedules are fetched from Yasno (external), not created/updated/deleted via admin API |

> **Note**: the three lookup operations are **proxies to Yasno**, not reads of
> local state: `OutagesScheduleService.fetch_regions` /
> `fetch_providers_for_region` / `fetch_queues` call the Yasno API on every
> request. Only `schedule/{queue}` reads the Redis hash. Processing owns the
> fetch job that writes that hash (6.3b).

#### Users & Permissions (Domain)

| Operation | Endpoint                          | Description |
| --------- | --------------------------------- | ----------- |
| List    | `GET /internal/v1/users`          | Transitional read; moves to Identity Service (separate identity DB) in Phase 7 (#189). Legacy `POST /api/users/users` |
| Get     | `GET /internal/v1/users/{id}`     | Single domain user |
| Upsert  | `PUT /internal/v1/users/{id}`     | Admin only; legacy `PUT /api/users/save` (create + edit, may return a reset token) |
| Delete  | `DELETE /internal/v1/users/{id}`  | Admin only |
| Reporter token | `POST /internal/v1/users/{id}/reporter-token` | Admin only; legacy `POST /api/users/generate-token/{id}` |
| Reporter token revoke | `DELETE /internal/v1/users/{id}/reporter-token` | Admin only; legacy `DELETE /api/users/delete-token/{id}` |

There is no `PATCH /users/{id}/permissions` route in the legacy service. The
domain user carries `is_active`, `is_reporter`, `report_mode` and an optional
`api_key`; identity (JWT/OIDC) stays out of Phase 6.

#### Bots

| Operation | Endpoint                        | Description |
| --------- | ------------------------------- | ----------- |
| List      | `GET /internal/v1/bots`         | Not paginated; legacy `GET /api/bots` |
| Get       | `GET /internal/v1/bots/{id}`    | Single bot  |
| Create    | `POST /internal/v1/bots`        | Admin only  |
| Update    | `PUT /internal/v1/bots/{id}`    | Admin only; legacy uses `PUT`, not `PATCH` |
| Delete    | `DELETE /internal/v1/bots/{id}` | Admin only  |

> **Note**: bot create/update also (un)register the Telegram webhook through
> `TelegramService.add_bot` / `remove_bot`. That side effect is external and
> must stay with the mutation, not move to a separate capability.

#### Chats & Allowed Chats

| Operation           | Endpoint                                   | Description |
| ------------------- | ------------------------------------------ | ----------- |
| Allowed chats       | `GET /internal/v1/allowed-chats`           | Legacy `POST /api/chats/allowedChats` |
| Chat requests       | `GET /internal/v1/chat-requests`           | Legacy `POST /api/chats/chatRequests` |
| Approve request     | `PATCH /internal/v1/chat-requests/{id}`    | Admin only; legacy `PATCH /api/chats/approve` |
| Reject request      | `DELETE /internal/v1/chat-requests/{id}`   | Admin only; legacy `PATCH /api/chats/reject` |
| Disallow chat       | `DELETE /internal/v1/allowed-chats/{id}`   | Admin only; legacy `PATCH /api/chats/disallow` |

Chat and bot names are resolved through the Telegram API on read, exactly as
`ChatsService._get_chat_and_bot_names` does today; an unreachable Telegram
yields the literal `"Invalid chat identifier"` / `"Invalid bot identifier"`.

#### Messages

| Operation | Endpoint                             | Description           |
| --------- | ------------------------------------ | --------------------- |
| List      | `GET /internal/v1/messages`                    | Not paginated; legacy `GET /api/messages/messages` |
| Get       | `GET /internal/v1/messages/{id}`               | Legacy `GET /api/messages/message/{id}` |
| Create    | `POST /internal/v1/messages`                   | Admin only; sets `migrated` (see Capability 1) |
| Update    | `PUT /internal/v1/messages/{id}`               | Admin only; legacy uses `PUT` |
| Delete    | `DELETE /internal/v1/messages/{id}`            | Admin only |
| State     | `PATCH /internal/v1/messages/{id}/state`       | Admin only; legacy `PATCH /api/messages/{id}/state` |
| Preview   | `POST /internal/v1/messages/preview`           | See Capability 1 |

> **Note**: `GET /internal/v1/messages` and `.../{id}` enrich each message with
> the Telegram channel and bot names, so a read can be slow or partially
> `"Invalid ... identifier"`. That behaviour is part of the contract.

#### Ext Data

| Operation | Endpoint                         | Description |
| --------- | -------------------------------- | ----------- |
| Query   | `POST /internal/v1/ext-data/query` | **Paginated, sortable, filterable**; legacy `POST /api/ext-data/list` (`ExtDataListRequest`) |
| Get     | `GET /internal/v1/ext-data/{id}` | Single record |
| Create  | `POST /internal/v1/ext-data`     | Admin only; legacy `POST /api/ext-data/create` |
| Delete  | `DELETE /internal/v1/ext-data/{id}` | Admin only |

> **Note**: `POST /api/ext-data/grid-power` is the **reporter** contract
> (`jwt_reporter_only`) used by `grid-reporter`. It is not an admin capability
> and does not move in Phase 6 — see Capability 7.

#### Ext Devices

| Operation | Endpoint                          | Description |
| --------- | --------------------------------- | ----------- |
| List    | `GET /internal/v1/ext-devices`    | Legacy `GET /api/ext-device`; not paginated |

> **Note**: there is no single-device admin route today, and
> `POST /api/ext-device/ping` stays on the back-end (Capability 5).

#### Push Topics

| Operation    | Endpoint                               | Description |
| ------------ | -------------------------------------- | ----------- |
| List (admin) | `GET /internal/v1/push-topics`         | Legacy `GET /api/push/topics/all`; includes `enabled`, `order`, `subscribers` |
| Update State | `PATCH /internal/v1/push-topics/{key}` | Admin only; legacy `PATCH /api/push/topics/{key}/state` |

> **Note**: `GET /api/push/topics` (enabled-only, no JWT) and the
> `POST /api/push/devices*` routes are **public app-device** contracts, not
> admin reads, and stay on the back-end.

#### Power Logs (Query API - NOT in snapshot)

| Operation | Endpoint                                      | Description      |
| --------- | --------------------------------------------- | ---------------- |
| Query     | `POST /internal/v1/buildings/{id}/power-logs` | Date-range query |

> **Note**: power logs are date-range queries and cannot be served from a finite
> snapshot. Processing must expose a query API for this.
>
> **Note**: the legacy route (`POST /api/dashboard/buildings/{id}/power-logs`,
> aliased as `/api/buildings/{id}/power-logs`) has **no** `jwt_required`
> dependency — it is reachable anonymously. The migration must preserve that,
> or the change is a security-behaviour change and needs its own decision.

#### Settings (System Settings)

| Operation | Endpoint                          | Description |
| --------- | --------------------------------- | ----------- |
| List      | `GET /internal/v1/settings`       | Grouped by category; legacy `GET /api/settings` (optional `?keys=`) |
| Get       | `GET /internal/v1/settings/{key}` | Single setting |
| Update    | `PUT /internal/v1/settings/{key}` | Admin only; rejects read-only settings with `409` |
| Bulk      | `POST /internal/v1/settings/bulk` | Admin only; one refresh hint per batch |

> **Note**: settings feed the snapshot (title, outage region/DSO/queue, estimate
> window), so every write triggers a snapshot refresh.

#### Dashboard Config

| Operation | Endpoint                          | Description |
| --------- | --------------------------------- | ----------- |
| Get       | `GET /internal/v1/dashboard-config` | Legacy `GET /api/dashboard/config` |
| Update    | `PUT /internal/v1/dashboard-config` | Admin only; writes the same settings as the form |

> **Note**: `grid-reporter` is a **client** of the `/api/ext-data/*` contract (posts via HTTP to `back-end`). This contract must survive Phase 6.2.

### 2a — Reads

List/get endpoints for: buildings, stations, outage-schedule lookups
(`/regions`, `/providers/{region}`, `/queues/{region}/{dso}` plus the Redis-backed
`schedule/{queue}`), users, bots, chats and allowed chats, messages, ext-data
(query + get), ext-devices, push-topics, settings, dashboard config and
power-logs. No writes.

### 2b — Mutations and audit

Create/update/delete for buildings, stations (`PATCH`), bots (`POST`/`PUT`/`DELETE`),
allowed chats and chat requests, messages (`POST`/`PUT`/`DELETE`/`PATCH state`),
push-topic state, settings (single + bulk), dashboard config, ext-data
(create/delete), user upsert/delete and reporter tokens. Plus:

- **Audit log** collection: `actor_sub` (from the back-end's JWT claims),
  `action`, `resource`, `resource_id`, `timestamp`, `request_id`. Written by
  Processing on every mutation, before the mutation is acknowledged.
- **Remove direct MongoDB access** for each migrated resource from the Python
  back-end. This is the exit condition for 2b as a whole.

### 2c — Remove the transitional refresh pub/sub

`processing/README.md` documents the `processing:triggers:snapshot-refresh`
channel as transitional: it exists only because the mutation and the rebuild
live in different processes. Once 2b moves the mutations into Processing, the
mutation path calls `RefreshCoordinator.request()` inline and the channel is
deleted rather than migrated onto a general event bus.

The publisher is gated on `FEATURE_PROCESSING_CUTOVER`, so the channel is inert
before the Phase 5 cutover and is only ever live while the legacy producer is
off. 6.2c therefore has to land after Phase 5, which the dependency graph
already encodes.

Deleting the channel means removing every layer that references it, not just the
subscriber:

- `processing/src/triggers/snapshot-refresh.subscriber.ts` and its test.
- `SNAPSHOT_REFRESH_CHANNEL`, `SnapshotRefreshNotification`,
  `SNAPSHOT_REFRESH_REASONS`, `parseSnapshotRefreshNotification` and the
  `shared/typescript/test/snapshot-refresh.test.ts` coverage in
  `shared/typescript/src/redis-keys.ts`.
- `SNAPSHOT_REFRESH_CHANNEL` and `build_refresh_notification` in
  `shared/python/shared/services/dashboard_snapshot/triggers.py`, plus
  `shared/python/tests/services/dashboard_snapshot/test_triggers.py`.
- The back-end publisher: `DashboardSnapshotService.notify_data_changed` and
  every `notify_data_changed(...)` call site (dashboard, stations, ext_data,
  ext_device, outages_schedule, settings), replaced by
  `RefreshCoordinator.request()` for mutations that move into Processing. The
  remaining Python-owned mutations keep calling `refresh_and_publish()`.
- The channel row in `docs/architecture/redis-conventions.md` and the
  "Refresh triggers" / "This path is transitional" sections of
  `processing/README.md`.

`POST /internal/v1/snapshots/refresh` stays — BFF cache-miss triggers still use
it, and after the cutover `handle_refresh_request` forwards to it.

### Migration Steps (Per Resource)

1. **Add Processing endpoints** with contract tests
2. **Back-end**: Add proxy routes, feature flag per resource (e.g., `FEATURE_BUILDINGS_VIA_PROCESSING`)
3. **Shadow mode**: Dual call, compare
4. **Cutover**: Enable flag, verify, remove MongoDB access for that resource
5. **Repeat** for each resource

### Authorization

- Processing validates the shared service bearer token on every route.
- The back-end remains the only caller and is responsible for the admin JWT
  check; Processing trusts the back-end boundary.
- Audit log: every mutation logs `actor_sub`, `action`, `resource`,
  `resource_id`, `timestamp`, `request_id`.
- Delegated user tokens are deferred to Phase 7 (#189).

### Exit Gate (Per Resource)

- Contract tests pass (OpenAPI + schema validation)
- Shadow parity ≥ 99.9% (24h)
- All admin UI flows work via Processing
- Legacy MongoDB access removed for that resource
- Rollback rehearsed (< 2 min)

### Exit Gate (2b as a whole)

- No Python route touches MongoDB for a migrated resource.
- Audit collection populated for 100% of mutations (verified by test).
- 2c completed; `snapshot-refresh.subscriber.ts` and the channel deleted.

---

## Capability 3: Deye Polling & Station Synchronization

Split into 3a (polling, the recurring side effect) and 3b (station sync and
Yasno schedule fetch, which run on their own cadences).

### Current Flow

```
back-end Scheduler (APScheduler) → Deye Client → MongoDB (measurements, stations)
```

### Target Flow

```
Processing Scheduler (lease-held) → Deye Client (TypeScript) → MongoDB
```

### Key Changes

- **Single poller**: the Processing lease ensures only one instance polls. The
  existing `ProcessingLease` is reused; no second lease mechanism.
- **Polling interval**: `DEYE_FETCH_INTERVAL` (default 120s), unchanged.
- **Deye client** is ported to TypeScript (`shared/python/shared/services/deye_api/client.py`
  is the reference).
- **Credentials come from `station_connections`, not from the environment.**
  `DEYE_BASE_URL` / `DEYE_APP_ID` / `DEYE_APP_SECRET` / `DEYE_EMAIL` /
  `DEYE_PASSWORD` only seed the synthetic "Default" connection when the
  collection is empty (`StationConnectionsService._migrate`). Real deployments
  hold one `StationConnection` document per Deye account, with `app_secret` and
  `password` encrypted by `SecretCipher` (Fernet keyed by `SECRET_KEY`). The
  Processing must read those documents and decrypt with the same `SECRET_KEY`, or
  it will poll nothing. A `SECRET_KEY` mismatch has to surface as a configuration
  error (`InvalidToken`), not as a silent "no data".
- **Station identity**: `Station.station_id` is the **Deye** station id used for
  API calls; `Station._id` is the Mongo key `StationData.station_id` stores.
  `add_station_data` upserts on `(station._id, last_update_time)`, so the port
  must keep that mapping and that uniqueness rule rather than keying on the Deye
  id.
- **No internal HTTP hop**: Processing writes through its own repositories,
  exactly as the snapshot builder already does. The
  `POST /internal/v1/measurements/batch` endpoints in the original draft are
  dropped — an HTTP call to itself would add a failure mode and buy nothing.

### Migration Steps

1. **Port the Deye client** to TypeScript with the ported unit tests, including
   the `StationConnection` decrypt step and the `station_id` → `_id` mapping.
2. **Implement polling in Processing** behind `FEATURE_DEYE_POLLING_PROCESSING`
   (the flag the Python job already checks) and the Processing lease.
3. **Shadow mode**: Processing polls and logs what it _would_ write; compare
   against the legacy measurements in MongoDB.
4. **Cutover**:
   - Verify the legacy `check_deye_status` job has stopped (it self-disables on
     the flag; confirm via metrics, not by reading the flag).
   - Confirm measurements appear in MongoDB from Processing.
5. **Rollback**: set the flag back to `false`; the legacy job resumes on its
   next interval.

### Exit Gate

- Zero data loss during cutover (measurement count matches)
- Polling interval maintained (p99 < 150s, matching current 120s default)
- Processing reads and decrypts every `StationConnection`; a `SECRET_KEY` mismatch
  fails loudly rather than polling nothing
- Legacy scheduler code removed (Phase 9)

---

## Capability 4: Cleanup / Retention Jobs

### Current Jobs

| Job             | Schedule    | Action                                                              |
| --------------- | ----------- | ------------------------------------------------------------------- |
| Delete old data | Daily 00:10 | Delete `StationData` and `ExtData` older than `STATISTIC_KEEP_DAYS` |

The boundary is strict: `StationData.last_update_time < now - keep_days` and
`ExtData.received_at < now - keep_days`. A `<=`, or a day added twice, is
over-deletion.

### Target

Same job, running in Processing scheduler under the Processing lease, gated
by `FEATURE_CLEANUP_PROCESSING` and using the same `STATISTIC_KEEP_DAYS`
(default 3).

### Migration Steps

1. **Fix the inverted legacy gate first.** `back-end/app/jobs/maintenance.py`
   runs the delete when the flag is **on**, the opposite of the convention. Flip
   it to `if not feature_flags.is_enabled(FeatureFlag.CLEANUP_PROCESSING)` in the
   same release that introduces Processing job, so exactly one owner is active
   for any flag value.
2. **Implement in Processing** with the same logic and `STATISTIC_KEEP_DAYS`.
3. **Shadow mode**: Processing logs what it _would_ delete; compare with the
   legacy job's actual deletions.
4. **Cutover**: the legacy job self-disables on the flag; verify via metrics.
5. **Verify**: deletion counts match, no over-deletion.

### Boundary test (required)

The cutoff is the part most likely to drift, so it gets an explicit test rather
than only a shadow comparison. In `processing/test`:

- `StationData` with `last_update_time` exactly `now - keep_days` **survives**.
- `StationData` one second older is deleted.
- `ExtData` with `received_at` exactly `now - keep_days` **survives**; one second
  older is deleted.
- A future timestamp is never deleted.
- The ported test asserts the same instants as the Python
  `delete_old_data(keep_days)` for a fixed clock, so the two implementations
  cannot disagree on the boundary.

### Exit Gate

- Shadow deletion list matches legacy 100% (7 days).
- Production run: deletion count within 1% of baseline.
- Boundary test proves the cutoff is `<` and not `<=` (see below).
- Rollback: flag on (legacy resumes), Processing idle.

---

## Capability 3b: Station Sync & Outage Schedule Fetch

Two schedulers that are neither polling nor cleanup, grouped because they share
the "run on a cadence, write shared state" shape.

| Job                       | Legacy schedule    | Action                                                         |
| ------------------------- | ------------------ | -------------------------------------------------------------- |
| `sync_deye_stations`      | Cron `*/3 0 * * *` | Sync stations that are _not_ flagged `sync_stations_on_poll`   |
| `update_outages_schedule` | Interval 5 min     | Resolve region/DSO settings, fetch Yasno schedules, write the Redis `outages_schedule` hash |

Both already self-disable on `FEATURE_DEYE_POLLING_PROCESSING` /
`FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING` (legacy runs when the flag is
**off** or unset); Processing jobs read the same flags and run when it is
**on**. The Yasno fetch has its own flag, separate from admin CRUD, so it can
cut over and roll back independently.

### Migration Steps

1. **Port the Yasno client and schedule normalisation** to TypeScript
   (`shared/python/shared/services/outages_schedule` is the reference), including
   the `SlotType` / `DayStatus` enums and the "keep only `Definite` slots"
   validator in `SchedulesResponse`.
2. **Port the region/DSO resolution, not just the fetch.**
   `update_outages_schedule` reads
   `DASHBOARD_OUTAGES_SCHEDULE_{ENABLED,REGION,DSO}_SETTING_KEY` from
   `system_settings`, falls back to the legacy `Kyiv`/`Yasno` ids when the
   configured value is a name, rewrites a name-valued setting to the numeric id
   (persisting `setting_type = "number"`), and returns early when the schedule is
   disabled. Dropping any of that changes which queue is written.
3. **Implement both jobs** in Processing scheduler under the lease.
4. **Shadow mode**: write to a `shadow:` schedule key and compare with the
   production hash; log station-sync results without writing. The `shadow:`
   prefix applies to the schedule **key** only — the production
   `outages_schedule` hash is the contract every consumer reads, and after
   cutover Processing writes it directly (there is no index to own).
5. **Cutover**: one job at a time, flag flip, verify via metrics. On-demand
   `POST /internal/v1/stations/{id}/sync` is added here, reusing the ported
   client.
6. **Rollback**: flag off; the legacy job resumes on its next tick and the Redis
   hash is written by whichever owner is active.

### Exit Gate

- 100% shadow match over 7 days for the schedule hash, field by field
- Station sync produces the same station documents as legacy
- On-demand sync works through Processing API
- Rollback rehearsed (< 2 min per job)

---

## Capability 5: Ping Check (ext-device)

### Current Flow

```
back-end Scheduler (interval 30s) → ExtDeviceService.check_pings() → ext_data / ext_device
```

### Target Flow

```
Processing Scheduler (lease) → same logic in TypeScript → MongoDB
```

`ExtDeviceService.check_pings` groups devices by user and treats a user as
grid-on when any device reported within 120 s; the assumed state is written to
`ext_data` only when it actually changes. The device-facing
`POST /api/ext-device/ping` route stays on the back-end (it is a reporter/client
contract, not an admin capability). Only the scheduled check moves.

### Migration Steps

1. **Add the missing flag check to the legacy job.** ✅
   `back-end/app/jobs/ping_check.py` had no `FeatureFlag` guard at all, so today
   Processing cannot take ownership without a deploy.
   `if not feature_flags.is_enabled(FeatureFlag.PING_CHECK_PROCESSING)` (new flag
   in `shared/python/shared/features`) is now in `ping_check`, defaulting to
   `false` so behaviour is unchanged.
2. **Port `check_pings`** and the assumed-state derivation to TypeScript,
   including the 120 s window and the naive-`updated_at` → UTC normalisation. ✅
   `processing/src/ext-device/grid-state.ts`.
3. **Implement behind `FEATURE_PING_CHECK_PROCESSING`** in the Processing
   scheduler; Processing job runs when the flag is on. ✅
   `PingCheckJob` + `PingCheckScheduler`, fenced by `PING_CHECK_LEASE_KEY`.
4. **Shadow mode**: log the derived state; compare with legacy `ext_data` writes. ✅
   `PingCheckShadowComparator`: read-only, `no-baseline` is not a mismatch.
5. **Cutover / rollback**: flag flip, one owner at a time. ⏳ Blocked on the
   7-day shadow match.

### Exit Gate

- 100% shadow match over 7 days
- No change to the `/api/ext-device/ping` contract
- Legacy job confirmed stopped via metrics
- Rollback rehearsed (< 2 min)

---

## Capability 6: Message Delivery (Telegram + FCM Push)

### Current Flow

```
back-end Scheduler (60s) → MessageProcessorService.periodic_send → Message Generator (Jinja2)
  → Telegram Bot API / FCM → MongoDB (last_sent_time)
```

`MessageProcessorService` holds two unrelated responsibilities, and only one of
them moves:

- `periodic_send()` — the 60 s delivery tick. **Moves to Processing.**
- `handle_incoming_message()` — the Telegram webhook reply (`pong '...'`) and the
  allowed-chat request flow. **Stays on the back-end** with
  `POST /api/tg/callback/{bot_id}`; it is request-driven, not a scheduled
  capability.

Note that the legacy `periodic_send` sends **Telegram only** — FCM push is a
separate service (`PushService`) triggered by domain events, not by this job.

### Target Flow

```
Processing Scheduler (lease) → Message Generator (TypeScript) → Telegram Bot API → MongoDB
```

### Critical Requirements

- **Single sender**: the Processing lease ensures only one instance sends.
- **Per-message ownership via `migrated`.** Processing delivers only
  `migrated == true` messages. To keep a single sender at all times, the legacy
  `periodic_send` gains the complementary filter (see below).
- **Idempotency**: each delivery has a deterministic `delivery_id`.
- **Deduplication**: **unique index on `delivery_id` in MongoDB** (survives a
  Redis flush). The index is created and owned by the Python back-end, which
  still owns index management until Phase 9; Processing only relies on it and
  treats a duplicate-key error as "already sent", not as a failure.
- **Delivery tracking**: status (`pending`, `sent`, `failed`, `retrying`) in
  MongoDB.
- **FCM**: use the `firebase-admin` Node SDK — the same Google API the Python
  `firebase-admin` package wraps. Batch size stays at 500 tokens per multicast.
  `FIREBASE_CREDENTIALS` is already defined in the shared `.env`.
- **Telegram**: plain HTTPS `sendMessage` with `parse_mode: "markdown"`, matching
  `TelegramService.send_message`; no SDK.

### Legacy `periodic_send` must filter on `migrated`

`back-end/app/services/message_processor/service.py::periodic_send` iterates
`self._messages.get_messages()` with no `migrated` filter. After 6.6 cutover the
Python job (for `migrated == false`) and Processing job (for `migrated ==
true`) would otherwise both be live and could send the same message twice.

Required change, in the release that enables Processing delivery job:

```python
# back-end/app/repositories/implementations/messages.py
async def get_messages(self, all: bool = False, migrated: bool | None = None):
    query = {} if all else {"enabled": True}
    if migrated is not None:
        query["migrated"] = migrated
    ...
```

and in `periodic_send`:

```python
messages = await self._messages.get_messages(migrated=False)
```

This is the "legacy keeps only what Processing does not own" rule: it is the
delivery twin of the inverted-gate fix, and it must ship **before** the flag is
turned on, not after.

### Delivery ID Format

```
delivery_id = sha256(template_id|recipient_id|scheduled_at_iso|params_json)[:16]
```

The fields are joined with an explicit separator. Plain concatenation lets
`("ab", "c")` and `("a", "bc")` hash identically.

### Migration Steps

1. **Fix the inverted legacy gate.**
   `back-end/app/jobs/messages.py` runs `periodic_send` when the flag is **on**.
   Flip it to `if not feature_flags.is_enabled(FeatureFlag.MESSAGE_DELIVERY_PROCESSING)`
   in the same release as step 2.
2. **Add the `migrated == False` filter** to the legacy `periodic_send` (above).
3. **Reuse the ported generator** from Capability 6.1 — delivery must call the
   same code path as preview.
4. **Implement Processing delivery scheduler** with lease + idempotency.
5. **Shadow mode**: generate deliveries, log but do not send; compare with the
   legacy sent messages.
6. **Cutover** (highest risk — separate maintenance window):
   - Confirm the legacy `periodic_send_message` job has stopped (flag)
   - Verify 0 deliveries from legacy for 10 min
   - Enable Processing delivery
   - Monitor: delivery success rate, latency, duplicates
7. **Rollback**: flag off; the legacy job resumes within one 60 s interval, and
   the `delivery_id` index stops it re-sending anything Processing completed.

### Exit Gate

- Shadow parity: 100% delivery list match (7 days)
- Production: 0 duplicate deliveries, success rate ≥ 99.5%
- Idempotency verified: a forced retry does not double-send
- A message with `migrated: false` is never delivered by Processing, and
  never by the legacy job either (both covered by tests)
- Rollback rehearsed and timed (< 3 min)

---

## Capability 7: Grid Reporter (Separate Service)

### Current State

- Separate `grid-reporter` service with its own Deye polling
- Runs independently, writes to MongoDB
- Has its own `ClientWorker` per client
- Is a **client** of the `/api/ext-data/*` HTTP contract

### Evaluation Needed

- Does it duplicate Deye polling from `back-end`?
- Should it be merged into Processing, or kept separate with its own lease?
- If merged: Processing needs multi-tenant Deye polling (different
  credentials per client)

**Decision**: this is an evaluation task, not a migration. Deliver a written
recommendation; do not move the service in Phase 6.

---

## Cross-Cutting Concerns

### Service-to-Service Auth

- **Processing**: validates `Authorization: Bearer $INTERNAL_API_TOKEN` on every
  `/internal/**` route via `InternalTokenGuard`; fails closed with `401` when the
  token is unset. Liveness/readiness (`/health/live`, `/health/ready`) stay
  public because container probes cannot send credentials.
- **Back-end**: the only caller; keeps the admin JWT check and forwards the
  acting admin's `sub` for the audit log. Its own `require_internal_token`
  answers `503` when *it* has no token configured and `401` for a bad one, so a
  proxy client must handle `401`, `503` and `504` distinctly (see 6.0).
- **Deferred to Phase 7 (#189)**: mTLS, service-identity JWTs and delegated
  user tokens.

### Contract Testing

- OpenAPI document published at
  `processing/contracts/processing-api.v1.openapi.json`, with a drift test in
  `processing/test` following the `back-end/contracts` precedent.
- Consumer-side tests in `back-end/tests` for the proxy routes.
- Versioned: `v1`, `v2` — breaking changes = new version.

### Observability (Per Capability)

| Metric                                         | Capability                    |
| ---------------------------------------------- | ----------------------------- |
| `processor_capability_{name}_duration_seconds` | All                           |
| `processor_capability_{name}_errors_total`     | All                           |
| `processor_capability_{name}_cutover_status`   | Gauge (0=legacy, 1=processing) |

These names are new and distinct from the existing `processing_job_*` family
(`processing_job_executions_total{job_name,result}` and
`processing_job_duration_seconds{job_name}`), which the reconciliation job
already uses. Either register the new metrics or reuse `processing_job_*` with a
`job_name` label — but pick one and state it, because "no `job=` filter is
needed" only holds if the capability metrics really are separate series. The
existing `dashboard_snapshot_*` metrics do need a `job=` filter; the new
capability metrics do not.

### Rollback Procedure Template (Per Capability)

Rollback is a single environment change with no deploy, but it is **not** always
"set the flag to false". The polarity differs per capability, and two legacy
gates are inverted today. Use the table below, not a generic template.

| Capability | Flag | Processing active | Legacy active | Rollback action |
| --- | --- | --- | --- | --- |
| 6.1 Message preview | `FEATURE_MESSAGE_PREVIEW_PROCESSING` | flag on (proxy route) | flag off | set flag **off** |
| 6.2a/2b Admin CRUD | `FEATURE_ADMIN_CRUD_PROCESSING` + per-resource flag | flag on | flag off | set flag **off** |
| 6.3a Deye polling | `FEATURE_DEYE_POLLING_PROCESSING` | flag on | flag off | set flag **off** |
| 6.3b Station sync / Yasno | `FEATURE_DEYE_POLLING_PROCESSING` / `FEATURE_OUTAGE_SCHEDULE_FETCH_PROCESSING` | flag on | flag off (or unset) | set flag **off** |
| 6.4 Cleanup | `FEATURE_CLEANUP_PROCESSING` | flag **off** (after the gate fix) | flag **on** | set flag **on** |
| 6.5 Ping check | `FEATURE_PING_CHECK_PROCESSING` (new) | flag on | flag off | set flag **off** |
| 6.6 Message delivery | `FEATURE_MESSAGE_DELIVERY_PROCESSING` | flag **off** (after the gate fix) | flag **on** | set flag **on** |

Until the gate fixes in 6.4 and 6.6 land, "flag off" leaves **no** owner for
cleanup and delivery; the rollback for those two is a redeploy of the previous
image, not a flag change. Do not enable Processing job before the
corresponding Python gate fix ships.

```markdown
## Rollback: {Capability Name}

**Trigger**: {Specific condition, e.g., error rate > 1% for 5 min}

**Preconditions**:
- Legacy gate polarity confirmed: {flag value that re-enables the legacy job}
- {For 6.6: legacy `periodic_send` filters `migrated == False`}

**Steps**:

1. Set `{FLAG}` to `{value}` (from the table above — not always `false`)
2. Verify Processing stops: `processor_capability_{name}_cutover_status == 0`
3. Verify the legacy job resumes: `processing_job_executions_total{job_name="..."}`
   increases, or the legacy log line appears
4. Confirm the effect: {e.g., "measurements appearing in MongoDB",
   "delete_old_data runs at 00:10", "messages sent again"}
5. {For 6.6: confirm no duplicate `delivery_id` — the unique index rejects
   re-sends of anything Processing already delivered}

**Owner**: {Team/Person}
**Max Time**: {e.g., 3 min}
**Communication**: #incidents channel
```

The shared `.env` is read by every service, so a flag flip is a single
deployment-wide change: there is no way to roll back one capability on one
service without affecting every consumer of that flag.

---

## Deployment Order & Dependencies

```
6.0 Shared foundation          ──► Blocks everything below
      │
      ├─► 6.1 Message Preview  ──► Independent after 6.0
      │
      ├─► 6.2a Admin reads     ──► After 6.0
      │        │
      │        └─► 6.2b Admin mutations + audit ──► 6.2c Delete refresh pub/sub
      │
      ├─► 6.3a Deye polling    ──► After 6.0
      │        │
      │        └─► 6.3b Station sync + Yasno fetch
      │
      ├─► 6.4 Cleanup          ──► After 6.0 (shares the scheduler)
      ├─► 6.5 Ping check       ──► After 6.0 (shares the scheduler)
      │
      └─► 6.6 Message delivery ──► Last (needs the generator from 6.1)
```

**Parallelizable after 6.0**: 6.1, 6.2a, 6.3a, 6.4 and 6.5 touch disjoint code
paths and can run concurrently. 6.6 is last because it is the highest risk and
reuses 6.1's generator.

---

## Test Checklist (Per Capability)

- [ ] Unit: Processing logic matches legacy behaviour (ported tests included)
- [ ] Contract: OpenAPI spec validated, consumer tests pass
- [ ] Integration: Back-end → Processing → MongoDB round-trip
- [ ] Shadow: parity run at the threshold in `migration-thresholds.md`, mismatch rate < 0.1%
- [ ] Cutover: Flag toggle works, verification steps documented
- [ ] Rollback: Drill completed < max time, no data loss
- [ ] Load: Processing handles 3× peak load for capability
- [ ] Chaos: Processing crashes mid-operation → lease transfer, no corruption
- [ ] Auth: Requests without the service token rejected (401)
- [ ] Audit: Mutations logged with actor, action, resource (2b only)
