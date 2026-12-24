import type { ClientMetadata } from "oidc-provider";
import {
  APP_BACKEND_OIDC_CLIENT_ID,
  APP_BACKEND_PROCESSING_SCOPE,
} from "@svitlo-power/shared-typescript";
import type { IdentityConfiguration } from "../config/identity.config.js";

export { PROCESSING_RESOURCE_URI } from "@svitlo-power/shared-typescript";

export const TOKEN_EXCHANGE_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:token-exchange";
export const ACCESS_TOKEN_TYPE =
  "urn:ietf:params:oauth:token-type:access_token";

const CLIENT_IDS = {
  ADMIN_UI: "admin-ui",
  ADMIN_BFF: "admin-bff",
  APP_BACKEND: APP_BACKEND_OIDC_CLIENT_ID,
  PROCESSING: "processing",
} as const;

const GRANT_TYPES = {
  AUTHORIZATION_CODE: "authorization_code",
  CLIENT_CREDENTIALS: "client_credentials",
  REFRESH_TOKEN: "refresh_token",
} as const;

const CLIENT_SCOPES = {
  ADMIN_UI: "openid profile email offline_access",
  ADMIN_BFF: "openid profile email offline_access domain:read domain:write",
  APP_BACKEND: APP_BACKEND_PROCESSING_SCOPE,
  PROCESSING: "domain:read domain:write",
} as const;

/**
 * Builds the static OIDC client registry for Phase 7a.
 *
 * Registered clients:
 *  - `admin-ui`: public Authorization Code + PKCE client for the Admin SPA
 *  - `admin-bff`: confidential client performing RFC 8693 token exchange
 *  - `app-back-end`: confidential service client for the mobile BFF
 *  - `processing`: confidential service client / resource audience
 *
 * No public/mobile clients are registered — public web and mobile remain
 * anonymous with `X-App-Token`.
 */
export function buildClients(config: IdentityConfiguration): ClientMetadata[] {
  return [
    {
      client_id: CLIENT_IDS.ADMIN_UI,
      client_name: "Svitlo Power Admin UI",
      token_endpoint_auth_method: "none",
      grant_types: [GRANT_TYPES.AUTHORIZATION_CODE, GRANT_TYPES.REFRESH_TOKEN],
      response_types: ["code"],
      redirect_uris: config.adminUiRedirectUris,
      post_logout_redirect_uris: config.adminUiPostLogoutRedirectUris,
      scope: CLIENT_SCOPES.ADMIN_UI,
    },
    {
      client_id: CLIENT_IDS.ADMIN_BFF,
      client_name: "Svitlo Power Admin BFF",
      client_secret: config.adminBffClientSecret,
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: [
        GRANT_TYPES.AUTHORIZATION_CODE,
        GRANT_TYPES.REFRESH_TOKEN,
        TOKEN_EXCHANGE_GRANT_TYPE,
        GRANT_TYPES.CLIENT_CREDENTIALS,
      ],
      response_types: ["code"],
      redirect_uris: config.adminUiRedirectUris,
      post_logout_redirect_uris: config.adminUiPostLogoutRedirectUris,
      scope: CLIENT_SCOPES.ADMIN_BFF,
    },
    {
      client_id: CLIENT_IDS.APP_BACKEND,
      client_name: "Svitlo Power App Back-End",
      client_secret: config.appBffClientSecret,
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: [GRANT_TYPES.CLIENT_CREDENTIALS],
      response_types: [],
      redirect_uris: [],
      scope: CLIENT_SCOPES.APP_BACKEND,
    },
    {
      client_id: CLIENT_IDS.PROCESSING,
      client_name: "Svitlo Power Processing Service",
      client_secret: config.processingClientSecret,
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: [GRANT_TYPES.CLIENT_CREDENTIALS],
      response_types: [],
      redirect_uris: [],
      scope: CLIENT_SCOPES.PROCESSING,
    },
  ];
}
