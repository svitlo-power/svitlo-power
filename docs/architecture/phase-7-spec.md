# Phase 7 Spec: Identity Boundary Migration

## Objective
Introduce a dedicated Identity Service (OIDC provider) backed by a **separate identity database**, migrate `users` and `login_history` from the main database (`svitlo_power`) into it via a migration script, route all `back-end` and `processing` user operations through the Identity Service, and migrate **admin** clients to the new issuer. **Public web and mobile remain anonymous** — no login migration needed for them. Run in parallel with dashboard/processing migration.

## Current State
- **Admin auth**: JWT access/refresh tokens issued by `back-end` (`/api/auth/login`)
- **Public web**: Anonymous (no login)
- **Mobile (Android)**: Anonymous, uses static `X-App-Token` header
- **User & login history store**: Main MongoDB database `svitlo_power` (`users` and `login_history` collections)
- **Admin UI**: Uses JWT tokens from `back-end`

## Target State
- **Identity Service**: NestJS + `oidc-provider` (panva) — standards-compliant OIDC provider
- **Identity database**: **Separate MongoDB database** (e.g., `svitlo_power_identity`), isolated from `svitlo_power` with dedicated credentials scoped exclusively to that database
- **Users & login history**: Owned exclusively by the Identity Service in the identity database (`users`, `login_history`, OIDC clients/sessions/tokens)
- **Back-end & Processing user operations**: **All** user and `login_history` reads/writes from both `back-end` and `processing` go to the Identity Service API (neither accesses `users` or `login_history` in `svitlo_power` after cutover)
- **Domain bindings**: Any Processing-specific authorization metadata or external bindings link to Identity Service users via stable `sub`
- **Admin BFF**: Validates tokens with Identity Service, exchanges for Processing-audience tokens
- **Public/Mobile**: Unchanged (anonymous, `X-App-Token`)

## Architecture

```
┌─────────────┐     OIDC / OAuth2      ┌──────────────────────┐
│  Admin UI   │───────────────────────►│                      │
│  (browser)  │◄───────────────────────│  Identity Service    │
└─────────────┘   Authorization Code   │  (NestJS +           │     ┌─────────────────────────┐
         │                              │   oidc-provider)     │────►│  Identity DB            │
         │                              │                      │     │  (svitlo_power_identity)│
         │                              │  - users             │     │  - users                │
         │                              │  - login_history     │     │  - login_history        │
         │                              │  - Credentials/MFA   │     │  - OIDC clients/tokens  │
         │                              │  - Token issuance    │     └─────────────────────────┘
         │                              │  - Session/reset mgmt│
         │                              └───────┬──────▲───────┘
         │                                      │      │
         │                   Token Exchange /   │      │ User & login_history
         ▼                   User API calls     ▼      │ operations
┌─────────────┐     Service-to-Service    ┌────────────┴───────┐
│  Admin BFF  │──────────────────────────►│                    │
│  (back-end) │◄──────────────────────────│  Processing        │
└─────────────┘   (mTLS + User Token)     │  (validates        │
                                          │   user token)      │
                                          └────────────────────┘
```

**Public/Mobile**: No change — continue using `X-App-Token` / anonymous access.

## Deliverables

### 1. Identity Service (NestJS)
**Stack**: NestJS + `oidc-provider` (panva) — **not** `openid-client` (that's a relying-party library)

**Features**:
- Authorization Code Flow + PKCE (for admin UI)
- Client Credentials Flow (service-to-service)
- Token Exchange (RFC 8693) — BFF exchanges user token for Processing-audience token
- MFA (TOTP, WebAuthn) — optional/future
- Password reset (email) — optional/future
- Session management (refresh tokens, revocation)
- Internal & Admin API for **all** `users` and `login_history` operations (CRUD, lookup, auth profile, token management, login history recording and querying)

**Data Model** (separate MongoDB database, e.g., `svitlo_power_identity`, dedicated DB credentials):
```typescript
// Identity-owned collections in the separate identity database
interface IdentityUser {
  _id: ObjectId;
  sub: string;                    // Stable, immutable (UUID)
  email: string;                  // Unique, verified
  emailVerified: boolean;
  passwordHash: string;           // Argon2id (migrated hashes rehashed on first login)
  mfa: { totp?: string; webauthn?: WebAuthnCredential[] };
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt?: Date;
}

interface LoginHistoryEntry {
  _id: ObjectId;
  userId: string;                 // Matches IdentityUser._id / sub mapping
  // ...existing login_history fields migrated from svitlo_power.login_history
  createdAt: Date;
}

interface Client {
  _id: ObjectId;
  clientId: string;
  clientSecretHash: string;       // For confidential clients
  redirectUris: string[];
  grantTypes: string[];           // ['authorization_code', 'client_credentials', 'urn:ietf:params:oauth:grant-type:token-exchange']
  responseTypes: string[];        // ['code']
  scope: string;                  // 'openid profile email offline_access'
  audience: string[];             // ['processing', 'admin-bff']
  isFirstParty: boolean;          // True for our UIs
}
```

### 2. Database Migration Script (`svitlo_power` → identity database)
Move `users` and `login_history` from the main database (`svitlo_power`) into the separate identity database (e.g., `svitlo_power_identity`).

**Requirements**:
- **Idempotent & resumable**: Safe to re-run without duplicating records (upsert by `_id` / stable key).
- **Dry-run mode**: `--dry-run` reports document counts and validation issues without writing.
- **Preserve IDs & references**: Keep existing `_id` values and record a deterministic mapping to OIDC `sub` so existing audit logs and domain references stay valid.
- **Password hash preservation**: Import existing password hashes and rehash to Argon2id on first successful login (avoid forced temp password resets).
- **Indexes**: Recreate all required unique/query indexes on `users` and `login_history` in the target database before cutover.
- **Verification**: Compare source vs target document counts, sampled document checksums, and key uniqueness after migration.
- **Non-destructive**: Do **not** drop `svitlo_power.users` or `svitlo_power.login_history` during Phase 7; retain them read-only for rollback until Phase 9 sign-off.
- **Delta sync / cutover window**: Run an initial backfill before cutover, then a final delta sync during the write-quiesced cutover step before flipping `back-end` and `processing` to the Identity Service.

### 3. Routing All User Operations to Identity
After cutover:
- **`back-end`** routes profile, user-management CRUD, reporter-token management, and `login_history` reads/writes to the **Identity Service** API.
- **`processing`** routes all user and `login_history` reads/writes (including admin user queries/mutations migrated in Phase 6.2) to the **Identity Service** API.
- Neither service queries `users` or `login_history` in `svitlo_power` for operations routed to Identity.
- Authenticate service-to-service calls from `back-end` and `processing` to Identity Service using client credentials / mTLS on the private network.

The legacy password-login, refresh, and password-change flows remain on the
back-end until Phase 7.5; their credential reads are outside the Phase 7.4
route cutover.

Phase 7.4 introduces independent rollout switches: `FEATURE_USERS_VIA_IDENTITY`
and `FEATURE_LOGIN_HISTORY_VIA_IDENTITY` (both default off). Set
`IDENTITY_API_URL` and share `INTERNAL_API_TOKEN` with Identity, Processing,
and the Python back-end before enabling them. User/profile/lookup/token and
reporter/device user-name operations use the first flag; login-history reads
and recording use the second. Identity errors are never hidden by a read from
the retained Mongo collections: 400/404 (and user-conflict 409) remain domain
responses, an unconfigured or unavailable Identity service returns 502/503.
Identity user reads expose `hasApiKey` only; the secret token is returned only
by the explicit token-creation operation.

Rollback is to set the corresponding switch off so each service resumes its
legacy Mongo path; apply the configuration change by restarting the affected
service, without rebuilding or redeploying its image. Keep the legacy
collections intact until Phase 9.

### 4. Token Exchange Flow
**Admin BFF → Identity Service**:
```
POST /token
Authorization: Basic <bff-client-id:secret>
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<user-access-token>
&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&requested_token_type=urn:ietf:params:oauth:token-type:access_token
&audience=processing
&scope=domain:read domain:write
```

**Response**:
```json
{
  "access_token": "eyJ...",  // JWT, audience=processing, sub=user-sub
  "token_type": "Bearer",
  "expires_in": 300
}
```

### 5. Processing Token Validation
- Validates JWT: signature (JWKS from Identity), `aud=processing`, `exp`, `iss`
- Extracts `sub` → resolves user context via `IdentityBinding` (for domain-specific permissions/bindings if separate) or Identity Service claims
- Checks domain permissions for requested operation

### 6. Identity Binding (Processing-Owned, Optional Domain Metadata)
```typescript
interface IdentityBinding {
  _id: ObjectId;
  identitySub: string;          // Links to Identity Service user
  domainUserId: string;         // Processing's domain reference ID
  roles: string[];              // ['admin', 'reporter', 'viewer']
  buildingAccess: string[];     // Building IDs user can access
  createdAt: Date;
  updatedAt: Date;
}
```
- **Identity Service**: Sole owner and writer of `users` and `login_history` in the separate identity database; never writes Processing domain bindings directly.
- **Processing**: Never accesses `svitlo_power.users` or `svitlo_power.login_history`; all user/login_history operations go to Identity Service. Sole writer of domain bindings if used.

### 7. Client Migration Strategy (Admin Only)

#### Phase 7a: Deploy Identity Service & Separate Database (Parallel)
- Provision separate identity database (e.g., `svitlo_power_identity`) with isolated credentials
- Deploy Identity Service alongside legacy auth
- Create clients: `admin-ui`, `admin-bff`, `processing`
- **No public/mobile clients** — they stay anonymous
- Implement and test the `users` + `login_history` migration script in staging
- Legacy auth remains for admin UI during transition

#### Phase 7b: Migrate Data & Admin UI
1. Run initial backfill migration of `users` and `login_history` from `svitlo_power` → identity database
2. Run verification checks (counts, indexes, hash compatibility)
3. Perform final delta sync and switch `back-end` and `processing` user/`login_history` operations to Identity Service API
4. Admin UI → Identity Service (Authorization Code + PKCE)
5. Admin BFF validates token with Identity (introspection or JWKS) and exchanges token for `processing` audience
6. Feature flag: `ADMIN_UI_OIDC_ENABLED`

#### Phase 7c: Legacy Admin Auth Deprecation
- Legacy JWT/session validation remains in BFF during migration
- BFFs accept both legacy and OIDC tokens (distinguish by `iss` claim)
- After 100% admin migration + 2-week observation: remove legacy validation and legacy `users`/`login_history` repository paths
- Drop `svitlo_power.users` and `svitlo_power.login_history` only during Phase 9 retirement after sign-off

## Migration Steps (Detailed)

### Step 1: Identity Service & Separate DB Deploy (Week 1-2)
- [ ] Provision separate MongoDB database (`svitlo_power_identity`) + dedicated credentials
- [ ] NestJS project with `oidc-provider`
- [ ] Schemas and indexes for `users`, `login_history`, and OIDC collections in the identity database
- [ ] Client registration (3 clients: `admin-ui`, `admin-bff`, `processing`)
- [ ] Internal & admin APIs for all `users` and `login_history` operations
- [ ] JWKS endpoint (`/.well-known/jwks.json`)
- [ ] Discovery endpoint (`/.well-known/openid-configuration`)
- [ ] Health checks, metrics, logging
- [ ] Staging deploy, smoke tests

### Step 2: Data & Admin User Migration (Week 3)
- [ ] Migration script: copy `users` and `login_history` from `svitlo_power` to identity database (`--dry-run`, idempotent upsert, index creation, count/checksum verification, `sub` mapping, password hash import with rehash-on-login)
- [ ] Execute dry-run and backfill in staging, then production
- [ ] Switch `back-end` and `processing` user and `login_history` operations to Identity Service API (behind feature flag for rollback)
- [ ] Admin UI: Add "Login with OIDC" button (alongside legacy)
- [ ] Admin BFF: Accept OIDC tokens, exchange for `processing`
- [ ] Shadow: Both auth paths work, compare user resolution
- [ ] Cutover: Admin UI defaults to OIDC, legacy hidden
- [ ] Rollback: Legacy login and legacy DB reads/writes re-enabled

### Step 3: Legacy Removal (Week 4+)
- [ ] 2-week observation at 100% OIDC for admin and 100% user ops on Identity Service
- [ ] Remove legacy token validation from Admin BFF
- [ ] Remove legacy login endpoints from `back-end`
- [ ] Remove legacy `users` and `login_history` repositories/clients from `back-end` and `processing`
- [ ] Remove legacy user session code
- [ ] Keep `svitlo_power.users` and `svitlo_power.login_history` archived until Phase 9 deletion

## Exit Gates

### Phase 7a (Identity Service Deployed)
| Criterion | Threshold |
|-----------|-----------|
| Separate identity DB provisioned + isolated creds | Verified |
| OIDC discovery + JWKS accessible | 100% |
| Token issuance (all flows) | Works in staging |
| Token exchange (Admin BFF → Processing) | Works in staging |
| User & `login_history` migration script tested | Dry-run + backfill + verify pass in staging |
| MFA enrollment + challenge | Works (when enabled) |
| Password reset flow | Works (when enabled) |
| Admin/Internal API (`users` + `login_history` CRUD) | Works |
| Load test: 100 auth req/s | p99 < 200ms |

### Phase 7b (Data & Admin Migrated)
| Criterion | Threshold |
|-----------|-----------|
| `users` and `login_history` count & checksum parity | 100% |
| `back-end` and `processing` user ops via Identity | 100% (0 direct `svitlo_power.users`/`login_history` queries) |
| Admin login success rate | ≥ 99.9% |
| Token exchange success rate | 100% |
| Processing validates user tokens | 100% |
| Admin UI flows (all) | Work end-to-end |
| Rollback tested | < 2 min |

### Phase 7c (Legacy Removed)
| Criterion | Threshold |
|-----------|-----------|
| 0 legacy token validations in logs | 14 days |
| 0 direct `svitlo_power.users`/`login_history` accesses | 14 days |
| All admin clients on OIDC | 100% |
| Identity Service HA | 2+ replicas (when required) |

## Rollback Procedures

### Admin & User Ops Rollback
1. Feature flag: `ADMIN_UI_OIDC_ENABLED=false`
2. Revert `back-end` and `processing` user/`login_history` routing flags to legacy `svitlo_power` collections (still intact and retained until Phase 9)
3. UI reverts to legacy login form
4. BFF accepts legacy tokens
5. Identity Service and identity database remain running

### Full Rollback (Emergency)
1. Admin flag `false` and user ops routing reverted to legacy
2. Legacy auth fully active against retained `svitlo_power.users` / `svitlo_power.login_history`
3. Identity Service scaled to 0 (optional)
4. **Account mappings preserved** — `sub` mappings and `IdentityBinding` links remain intact
5. Re-run delta migration script and re-cutover later with same `sub` values

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| OIDC library vulnerabilities | Use maintained library (`oidc-provider`); Dependabot; security scanning |
| Token exchange complexity | Start with simpler: Admin BFF validates user token directly (JWKS), adds `X-User-Sub` header to Processing calls; migrate to token exchange later |
| Migration drift / lost logins during cutover | Initial backfill + final delta sync during write-quiesced window; idempotent script; verify counts & checksums before flipping |
| Sub mismatch (legacy vs OIDC) | Migration script preserves `_id` and stores deterministic `userId` → OIDC `sub` mapping; Processing uses `sub` consistently |
| Session fixation | PKCE for admin client; short access tokens (5 min); refresh token rotation |
| Identity Service downtime | HA replicas as needed; health checks; BFFs cache JWKS (5 min TTL); graceful degradation |
| Public/mobile auth | **No change** — they remain anonymous with `X-App-Token` |

## Test Checklist

- [ ] Unit: Identity Service issues valid tokens (all flows)
- [ ] Unit: Token exchange returns Processing-audience token
- [ ] Unit: Processing validates token, maps `sub` to user context / domain binding
- [ ] Unit/Integration: Migration script (`--dry-run`, idempotency, `_id` preservation, `sub` mapping, index creation, verification)
- [ ] Integration: `back-end` → Identity Service (`users` + `login_history` CRUD)
- [ ] Integration: `processing` → Identity Service (`users` + `login_history` reads/writes)
- [ ] Integration: Admin UI → Identity → Admin BFF → Processing
- [ ] Contract: OpenID Connect certification tests (if applicable)
- [ ] Load: 100 concurrent auth flows, p99 < 200ms
- [ ] Chaos: Identity Service down → BFFs use cached JWKS, return 503 for new logins
- [ ] Security: Penetration test on auth flows & DB credential isolation
- [ ] Migration: Legacy `svitlo_power.users` and `svitlo_power.login_history` → identity DB verified
- [ ] Rollback: Admin flag and user ops routing rollback tested, legacy path works
- [ ] Verify: Public/mobile unchanged (anonymous, `X-App-Token`)
