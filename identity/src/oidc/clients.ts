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
      client_id: "admin-ui",
      client_name: "Svitlo Power Admin UI",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      redirect_uris: config.adminUiRedirectUris,
      post_logout_redirect_uris: config.adminUiPostLogoutRedirectUris,
      scope: "openid profile email offline_access",
    },
    {
      client_id: "admin-bff",
      client_name: "Svitlo Power Admin BFF",
      client_secret: config.adminBffClientSecret,
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: [TOKEN_EXCHANGE_GRANT_TYPE, "client_credentials"],
      response_types: [],
      redirect_uris: [],
      scope: "openid profile email domain:read domain:write",
    },
    {
      client_id: APP_BACKEND_OIDC_CLIENT_ID,
      client_name: "Svitlo Power App Back-End",
      client_secret: config.appBackendClientSecret,
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: ["client_credentials"],
      response_types: [],
      redirect_uris: [],
      scope: APP_BACKEND_PROCESSING_SCOPE,
    },
    {
      client_id: "processing",
      client_name: "Svitlo Power Processing Service",
      client_secret: config.processingClientSecret,
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: ["client_credentials"],
      response_types: [],
      redirect_uris: [],
      scope: "domain:read domain:write",
    },
  ];
}
