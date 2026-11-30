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
claims, and the Processor records the service identity.

## Capabilities & Order

| #   | Capability                                         | Source (Legacy)      | Target (Processor)                 | Cutover Type                 |
| --- | -------------------------------------------------- | -------------------- | ---------------------------------- | ---------------------------- |
| 0   | Shared foundation (schemas, repositories, OpenAPI) | —                    | `processing` + `shared/typescript` | Prerequisite                 |
| 1   | Message Preview                                    | `back-end` (admin)   | Processor HTTP API                 | Proxy → Direct               |
| 2a  | Admin Domain Queries                               | `back-end` (MongoDB) | Processor HTTP API                 | Proxy → Direct               |
| 2b  | Admin Domain Mutations                             | `back-end` (MongoDB) | Processor HTTP API                 | Proxy → Direct               |
| 2c  | Remove transitional refresh pub/sub                | `back-end` publisher | —                                  | Deletion                     |
| 3a  | Deye Polling                                       | `back-end` scheduler | Processor scheduler                | Lease transfer               |
| 3b  | Station Sync & Outage Schedule Fetch               | `back-end` scheduler | Processor scheduler                | Lease transfer               |
| 4   | Cleanup/Retention Jobs                             | `back-end` scheduler | Processor scheduler                | Lease transfer               |
| 5   | Ping Check (ext-device)                            | `back-end` scheduler | Processor scheduler                | Lease transfer               |
| 6   | Message Delivery (Telegram + FCM)                  | `back-end` scheduler | Processor scheduler                | Lease transfer + idempotency |
| 7   | Grid Reporter (separate service)                   | `grid-reporter`      | Processor or keep separate         | Evaluate                     |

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
   exist in `shared/python/shared/features`. Processing reads the same
   variables so both sides agree on who owns a capability.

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
Admin UI → back-end → Processor POST /internal/v1/messages/preview → Preview Response
```

### Processor API Contract (Derived from existing `POST /api/messages/getPreview`)

**Endpoint**: `POST /internal/v1/messages/preview`
**Auth**: `Authorization: Bearer $INTERNAL_API_TOKEN` (see above)
**Request**:

```json
{
  "topicId": "outage-alert",
  "params": {
    "buildingId": "building-123",
    "outageStart": "2026-10-27T10:00:00Z",
    "outageEnd": "2026-10-27T14:00:00Z"
  },
  "locale": "uk"
}
```

**Response**:

```json
{
  "renderedSubject": "Planned outage for building-123",
  "renderedBody": "Dear customer, ...",
  "metadata": {
    "topicId": "outage-alert",
    "generatedAt": "2026-10-27T09:00:00Z",
    "recipientCount": 1
  }
}
```

### Migration Steps

1. **Port the generator** into `processing/src/messages/generator/` — the
   `TemplateMethod` variants (`AverageRequest`, `AverageAllRequest`,
   `AverageMinutesRequest`, `AssumedStateRequest`,
   `EstimateDischargeTimeRequest`, `GetExtGridStateRequest`), the timezone
   handling and the station-data population all have to behave identically.
   Port the unit tests from `back-end/tests` alongside the code.
2. **Add Processor endpoint** `POST /internal/v1/messages/preview` with DTOs.
3. **Add contract tests** (request/response schema, preview vs delivery parity).
4. **Back-end**: Add proxy route → Processor, feature flag `MESSAGE_PREVIEW_VIA_PROCESSOR`.
5. **Shadow mode**: Call both, compare responses, log mismatches.
6. **Cutover**: Enable flag, verify parity, **disable via flag** (remove legacy generator code in Phase 9).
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
Admin UI → back-end → Processor HTTP API → MongoDB → Response
```

### Processor API Contracts (Versioned, OpenAPI)

#### Buildings

| Operation | Endpoint                             | Description           |
| --------- | ------------------------------------ | --------------------- |
| List      | `GET /internal/v1/buildings`         | Paginated, filterable |
| Get       | `GET /internal/v1/buildings/{id}`    | Single building       |
| Create    | `POST /internal/v1/buildings`        | Admin only            |
| Update    | `PATCH /internal/v1/buildings/{id}`  | Admin only            |
| Delete    | `DELETE /internal/v1/buildings/{id}` | Admin only            |

#### Stations (Deye devices)

| Operation | Endpoint                               | Description       |
| --------- | -------------------------------------- | ----------------- |
| List      | `GET /internal/v1/stations`            | Paginated         |
| Get       | `GET /internal/v1/stations/{id}`       | Single station    |
| Sync      | `POST /internal/v1/stations/{id}/sync` | Trigger Deye sync |

#### Outage Schedules

| Operation   | Endpoint                                    | Description                                                                            |
| ----------- | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| List        | `GET /internal/v1/outage-schedules`         | Filter by queue, date range                                                            |
| Get         | `GET /internal/v1/outage-schedules/{queue}` | Single schedule                                                                        |
| **No CRUD** | —                                           | Schedules are fetched from Yasno (external), not created/updated/deleted via admin API |

> **Note**: Admin APIs for schedules are lookups only: `/api/outagesSchedule/regions`, `/providers/{region}`, `/queues/{region}/{dso}`. The Processor owns the fetch job that writes to Redis.

#### Users & Permissions (Domain)

| Operation          | Endpoint                                    | Description                 |
| ------------------ | ------------------------------------------- | --------------------------- |
| List               | `GET /internal/v1/users`                    | Domain users (not identity) |
| Get                | `GET /internal/v1/users/{id}`               | Profile + permissions       |
| Update Permissions | `PATCH /internal/v1/users/{id}/permissions` | Admin only                  |

#### Bots

| Operation | Endpoint                        | Description |
| --------- | ------------------------------- | ----------- |
| List      | `GET /internal/v1/bots`         | Paginated   |
| Get       | `GET /internal/v1/bots/{id}`    | Single bot  |
| Create    | `POST /internal/v1/bots`        | Admin only  |
| Update    | `PATCH /internal/v1/bots/{id}`  | Admin only  |
| Delete    | `DELETE /internal/v1/bots/{id}` | Admin only  |

#### Chats & Allowed Chats

| Operation           | Endpoint                                 | Description |
| ------------------- | ---------------------------------------- | ----------- |
| List Chats          | `GET /internal/v1/chats`                 | Paginated   |
| Get Chat            | `GET /internal/v1/chats/{id}`            | Single chat |
| List Allowed Chats  | `GET /internal/v1/allowed-chats`         | Paginated   |
| Create Allowed Chat | `POST /internal/v1/allowed-chats`        | Admin only  |
| Delete Allowed Chat | `DELETE /internal/v1/allowed-chats/{id}` | Admin only  |

#### Messages

| Operation | Endpoint                             | Description           |
| --------- | ------------------------------------ | --------------------- |
| List      | `GET /internal/v1/messages`          | Paginated, filterable |
| Get       | `GET /internal/v1/messages/{id}`     | Single message        |
| Create    | `POST /internal/v1/messages`         | Admin only            |
| Update    | `PATCH /internal/v1/messages/{id}`   | Admin only            |
| Delete    | `DELETE /internal/v1/messages/{id}`  | Admin only            |
| Preview   | `POST /internal/v1/messages/preview` | See Capability 1      |

#### Ext Data

| Operation | Endpoint                         | Description   |
| --------- | -------------------------------- | ------------- |
| List      | `GET /internal/v1/ext-data`      | Paginated     |
| Get       | `GET /internal/v1/ext-data/{id}` | Single record |

#### Ext Devices

| Operation | Endpoint                            | Description   |
| --------- | ----------------------------------- | ------------- |
| List      | `GET /internal/v1/ext-devices`      | Paginated     |
| Get       | `GET /internal/v1/ext-devices/{id}` | Single device |

#### Push Topics

| Operation    | Endpoint                               | Description  |
| ------------ | -------------------------------------- | ------------ |
| List         | `GET /internal/v1/push-topics`         | Paginated    |
| Get          | `GET /internal/v1/push-topics/{key}`   | Single topic |
| Update State | `PATCH /internal/v1/push-topics/{key}` | Admin only   |

#### Power Logs (Query API - NOT in snapshot)

| Operation | Endpoint                                      | Description      |
| --------- | --------------------------------------------- | ---------------- |
| Query     | `POST /internal/v1/buildings/{id}/power-logs` | Date-range query |

> **Note**: Power logs are date-range queries and cannot be served from a finite snapshot. The Processor must expose a query API for this.

> **Note**: `grid-reporter` is a **client** of the `/api/ext-data/*` contract (posts via HTTP to `back-end`). This contract must survive Phase 6.2.

### 2a — Reads

List/get endpoints for: buildings, stations, outage-schedule lookups
(`/regions`, `/providers/{region}`, `/queues/{region}/{dso}`), users, bots,
chats and allowed chats, messages, ext-data, ext-devices, push-topics,
power-logs. No writes.

### 2b — Mutations and audit

Create/update/delete for buildings, stations, bots, allowed chats, messages,
push-topic state, user permissions. Plus:

- **Audit log** collection: `actor_sub` (from the back-end's JWT claims),
  `action`, `resource`, `resource_id`, `timestamp`, `request_id`. Written by
  the Processor on every mutation, before the mutation is acknowledged.
- **Remove direct MongoDB access** for each migrated resource from the Python
  back-end. This is the exit condition for 2b as a whole.

### 2c — Remove the transitional refresh pub/sub

`processing/README.md` documents the `processing:triggers:snapshot-refresh`
channel as transitional: it exists only because the mutation and the rebuild
live in different processes. Once 2b moves the mutations into Processing, the
mutation path calls `RefreshCoordinator.request()` inline and the channel is
deleted rather than migrated onto a general event bus.

### Migration Steps (Per Resource)

1. **Add Processor endpoints** with contract tests
2. **Back-end**: Add proxy routes, feature flag per resource (e.g., `BUILDINGS_VIA_PROCESSOR`)
3. **Shadow mode**: Dual call, compare
4. **Cutover**: Enable flag, verify, remove MongoDB access for that resource
5. **Repeat** for each resource

### Authorization

- Processor validates the shared service bearer token on every route.
- The back-end remains the only caller and is responsible for the admin JWT
  check; the Processor trusts the back-end boundary.
- Audit log: every mutation logs `actor_sub`, `action`, `resource`,
  `resource_id`, `timestamp`, `request_id`.
- Delegated user tokens are deferred to Phase 7 (#189).

### Exit Gate (Per Resource)

- Contract tests pass (OpenAPI + schema validation)
- Shadow parity ≥ 99.9% (24h)
- All admin UI flows work via Processor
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
Processor Scheduler (lease-held) → Deye Client (TypeScript) → MongoDB
```

### Key Changes

- **Single poller**: the Processing lease ensures only one instance polls. The
  existing `ProcessingLease` is reused; no second lease mechanism.
- **Polling interval**: `DEYE_FETCH_INTERVAL` (default 120s), unchanged.
- **Deye client** is ported to TypeScript (`shared/python/shared/services/deye_api/client.py`
  is the reference). Credentials stay in the existing `DEYE_*` variables.
- **No internal HTTP hop**: the Processor writes through its own repositories,
  exactly as the snapshot builder already does. The
  `POST /internal/v1/measurements/batch` endpoints in the original draft are
  dropped — an HTTP call to itself would add a failure mode and buy nothing.

### Migration Steps

1. **Port the Deye client** to TypeScript with the ported unit tests.
2. **Implement polling in Processor** behind `FEATURE_DEYE_POLLING_PROCESSING`
   (the flag the Python job already checks) and the Processing lease.
3. **Shadow mode**: Processor polls and logs what it _would_ write; compare
   against the legacy measurements in MongoDB.
4. **Cutover**:
   - Verify the legacy `check_deye_status` job has stopped (it self-disables on
     the flag; confirm via metrics, not by reading the flag).
   - Confirm measurements appear in MongoDB from the Processor.
5. **Rollback**: set the flag back to `false`; the legacy job resumes on its
   next interval.

### Exit Gate

- Zero data loss during cutover (measurement count matches)
- Polling interval maintained (p99 < 150s, matching current 120s default)
- Station sync on-demand works via Processor API
- Legacy scheduler code removed (Phase 9)

---

## Capability 4: Cleanup / Retention Jobs

### Current Jobs

| Job             | Schedule    | Action                                                              |
| --------------- | ----------- | ------------------------------------------------------------------- |
| Delete old data | Daily 00:10 | Delete `StationData` and `ExtData` older than `STATISTIC_KEEP_DAYS` |

### Target

Same job, running in the Processor scheduler under the Processing lease, gated
by `FEATURE_CLEANUP_PROCESSING` (the flag the Python job already checks).

### Migration Steps

1. **Implement in Processor** with the same logic and `STATISTIC_KEEP_DAYS`
2. **Shadow mode**: Processor logs what it _would_ delete; compare with the
   legacy job's actual deletions
3. **Cutover**: the legacy job self-disables on the flag; verify via metrics
4. **Verify**: deletion counts match, no over-deletion

### Exit Gate

- Shadow deletion list matches legacy 100% (7 days)
- Production run: deletion count within 1% of baseline
- Rollback: flag off, legacy job re-enabled

---

## Capability 3b: Station Sync & Outage Schedule Fetch

Two schedulers that are neither polling nor cleanup, grouped because they share
the "run on a cadence, write shared state" shape.

| Job                       | Legacy schedule    | Action                                                         |
| ------------------------- | ------------------ | -------------------------------------------------------------- |
| `sync_deye_stations`      | Cron `*/3 0 * * *` | Sync stations that are _not_ flagged `sync_stations_on_poll`   |
| `update_outages_schedule` | Interval           | Fetch Yasno schedules, write the Redis `outages_schedule` hash |

Both already self-disable on `FEATURE_DEYE_POLLING_PROCESSING` /
`FEATURE_ADMIN_CRUD_PROCESSING`; the Processor jobs read the same flags.

### Migration Steps

1. **Port the Yasno client and schedule normalisation** to TypeScript
   (`shared/python/shared/services/outages_schedule` is the reference), including
   the slot/unit-schedule enums.
2. **Implement both jobs** in the Processor scheduler under the lease.
3. **Shadow mode**: write to a `shadow:` schedule key and compare with the
   production hash; log station-sync results without writing.
4. **Cutover**: one job at a time, flag flip, verify via metrics.
5. **Rollback**: flag off.

### Exit Gate

- 100% shadow match over 7 days for the schedule hash
- Station sync produces the same station documents as legacy
- Rollback rehearsed (< 2 min)

---

## Capability 5: Ping Check (ext-device)

### Current Flow

```
back-end Scheduler (interval 30s) → ExtDeviceService.check_pings() → ext_data / ext_device
```

### Target Flow

```
Processor Scheduler (lease) → same logic in TypeScript → MongoDB
```

`ExtDeviceService.check_pings` derives assumed grid state from device pings; the
device-facing `POST /api/ext-device/ping` route stays on the back-end (it is a
reporter/client contract, not an admin capability). Only the scheduled check
moves.

### Migration Steps

1. **Port `check_pings`** and the assumed-state derivation to TypeScript.
2. **Implement behind a flag** in the Processor scheduler.
3. **Shadow mode**: log the derived state; compare with legacy `ext_data` writes.
4. **Cutover / rollback**: flag flip.

### Exit Gate

- 100% shadow match over 7 days
- No change to the `/api/ext-device/ping` contract
- Rollback rehearsed (< 2 min)

---

## Capability 6: Message Delivery (Telegram + FCM Push)

### Current Flow

```
back-end Scheduler → Message Generator → Telegram Bot API / FCM → MongoDB (delivery log)
```

### Target Flow

```
Processor Scheduler (lease) → Message Generator (TypeScript) → Telegram Bot API / FCM → MongoDB
```

### Critical Requirements

- **Single sender**: the Processing lease ensures only one instance sends
- **Idempotency**: each delivery has a deterministic `delivery_id`
- **Deduplication**: **unique index on `delivery_id` in MongoDB** (survives a
  Redis flush). The index is created by the Python back-end, which still owns
  index management until Phase 9; the Processor only relies on it.
- **Delivery tracking**: status (pending, sent, failed, retrying) in MongoDB
- **FCM**: `firebase-admin` has no official TypeScript-free equivalent in use
  here — use the `firebase-admin` Node SDK, which is the same Google API.
- **Telegram**: plain HTTPS `sendMessage`, no SDK needed.

### Delivery ID Format

```
delivery_id = sha256(template_id + recipient_id + scheduled_at_iso + params_json)[:16]
```

### Migration Steps

1. **Reuse the ported generator** from Capability 6.1 — delivery must call the
   same code path as preview.
2. **Implement the Processor delivery scheduler** with lease + idempotency.
3. **Shadow mode**: generate deliveries, log but do not send; compare with the
   legacy sent messages.
4. **Cutover** (highest risk — separate maintenance window):
   - Confirm the legacy `periodic_send_message` job has stopped (flag)
   - Verify 0 deliveries from legacy for 10 min
   - Enable Processor delivery
   - Monitor: delivery success rate, latency, duplicates
5. **Rollback**: flag off, verify legacy resumes within one 60s interval.

### Exit Gate

- Shadow parity: 100% delivery list match (7 days)
- Production: 0 duplicate deliveries, success rate ≥ 99.5%
- Idempotency verified: retry doesn't double-send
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
- Should it be merged into the Processor, or kept separate with its own lease?
- If merged: the Processor needs multi-tenant Deye polling (different
  credentials per client)

**Decision**: this is an evaluation task, not a migration. Deliver a written
recommendation; do not move the service in Phase 6.

---

## Cross-Cutting Concerns

### Service-to-Service Auth

- **Processor**: validates `Authorization: Bearer $INTERNAL_API_TOKEN` on every
  `/internal/**` route via `InternalTokenGuard`; fails closed when unset.
- **Back-end**: the only caller; keeps the admin JWT check and forwards the
  acting admin's `sub` for the audit log.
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
| `processor_capability_{name}_cutover_status`   | Gauge (0=legacy, 1=processor) |

Metric names are new (no legacy collision), so no `job=` filter is needed —
unlike the `dashboard_snapshot_*` metrics.

### Rollback Procedure Template (Per Capability)

```markdown
## Rollback: {Capability Name}

**Trigger**: {Specific condition, e.g., error rate > 1% for 5 min}

**Steps**:

1. Set `{CAPABILITY}_VIA_PROCESSOR=false` (or equivalent flag)
2. Verify Processor stops processing (metrics, logs)
3. Set `{CAPABILITY}_LEGACY_ENABLED=true`
4. Verify legacy resumes (metrics, logs)
5. Confirm: {Specific verification, e.g., "measurements appearing in MongoDB"}

**Owner**: {Team/Person}
**Max Time**: {e.g., 3 min}
**Communication**: #incidents channel
```

Every capability in this phase is gated by a flag the Python side already
checks, so rollback is a single environment change with no deploy.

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

- [ ] Unit: Processor logic matches legacy behaviour (ported tests included)
- [ ] Contract: OpenAPI spec validated, consumer tests pass
- [ ] Integration: Back-end → Processor → MongoDB round-trip
- [ ] Shadow: parity run at the threshold in `migration-thresholds.md`, mismatch rate < 0.1%
- [ ] Cutover: Flag toggle works, verification steps documented
- [ ] Rollback: Drill completed < max time, no data loss
- [ ] Load: Processor handles 3× peak load for capability
- [ ] Chaos: Processor crashes mid-operation → lease transfer, no corruption
- [ ] Auth: Requests without the service token rejected (401)
- [ ] Audit: Mutations logged with actor, action, resource (2b only)
