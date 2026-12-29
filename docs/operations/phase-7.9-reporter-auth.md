# Phase 7.9 — Identity roles and OIDC reporter authentication

## Summary

- Identity users now store explicit `roles`: `admin` and/or `reporter`.
- OIDC access/ID tokens carry a `roles` claim; reporter tokens also carry the
  account's `report_mode` (`ping` or `event`).
- Admin-only API operations require the `admin` role. A reporter token alone
  cannot access admin endpoints; combined-role accounts keep both grants.
- New long-lived reporter tokens are signed by Identity (RS256) and are pasted
  into the existing reporter app / device exactly like the legacy token. No
  reporter-client code changes are required.
- Legacy HS256 reporter tokens continue to work during the transition.

## Feature flags

| Flag | Default | Effect |
| --- | --- | --- |
| `FEATURE_ADMIN_UI_OIDC_ENABLED` | `false` (existing) | When on, the Admin UI "generate reporter token" action routes through Identity and returns the Identity-signed RS256 reporter token. When off, Identity keeps minting the legacy HS256 token. |
| `FEATURE_LEGACY_REPORTER_AUTH_ENABLED` | `true` | While on, the back-end accepts legacy HS256 reporter tokens (`is_reporter: true`). Set to `false` to retire the legacy path. |

## Token claims

Identity reporter tokens are signed with the Identity JWKS key and contain:

```json
{
  "iss": "<IDENTITY_ISSUER>",
  "aud": "<IDENTITY_PROCESSING_AUDIENCE>",
  "sub": "<immutable identity subject>",
  "preferred_username": "<reporter name>",
  "name": "<reporter name>",
  "roles": ["reporter"],
  "report_mode": "ping"
}
```

The token is long-lived (no `exp`) to match the existing reporter-client
behaviour. Deactivating the user, removing the reporter role, or changing the
account's `report_mode` invalidates the token on the resource server because
reporting operations validate the current account state with Identity.

## Migration procedure

1. Deploy the Identity service and run the role backfill (dry run first) against
   the Identity database:

   ```javascript
   use svitlo_power_identity
   // paste identity/scripts/migrate-user-roles.js
   // repeat with IDENTITY_ROLE_MIGRATION_OPTIONS.dryRun = false
   ```

   The script maps `is_admin` → `admin` and `is_reporter` → `reporter`,
   preserving both when both flags are set. The Identity migration script also
   applies the same mapping when importing legacy users.

2. Enable `FEATURE_ADMIN_UI_OIDC_ENABLED=true` and restart the back-end and
   Identity. Generate a fresh reporter token from the Admin UI for each
   reporter and paste it into the reporter app/device. The token is shown once;
   replacing the stored token is safe because validation is self-contained.

3. Keep `FEATURE_LEGACY_REPORTER_AUTH_ENABLED=true` until all reporter clients
   have the new token. Confirm that no legacy reporter token is in use.

4. Set `FEATURE_LEGACY_REPORTER_AUTH_ENABLED=false` and restart the back-end.
   Legacy HS256 reporter tokens are then rejected with `403`.

## Rollback

- To restore legacy token issuance, set
  `FEATURE_ADMIN_UI_OIDC_ENABLED=false` and restart the back-end/Identity.
  Admin UI token generation returns the old HS256 token again.
- To restore acceptance of already-issued legacy tokens, set
  `FEATURE_LEGACY_REPORTER_AUTH_ENABLED=true` (its default) and restart the
  back-end.
- Identity-signed reporter tokens remain valid while the issuer JWKS and the
  reporter account remain unchanged.

## Retirement of the legacy path

After the observation period:

1. Verify all reporter clients use Identity-signed tokens.
2. Set `FEATURE_LEGACY_REPORTER_AUTH_ENABLED=false`.
3. Remove the legacy HS256 minting code and the legacy `is_reporter` claim
   handling in a follow-up cleanup. Keep `FEATURE_ADMIN_UI_OIDC_ENABLED` on so
   reporter token generation continues to use Identity.
