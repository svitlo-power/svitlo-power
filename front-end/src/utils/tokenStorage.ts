export const getAccessToken = (): string => {
  return localStorage.getItem("access_token") as string;
};

export const getRefreshToken = (): string => {
  return localStorage.getItem("refresh_token") as string;
};

export const removeTokens = (): void => {
  localStorage.removeItem("token");
  localStorage.removeItem("access_token");
  localStorage.removeItem("refresh_token");
};

export const setTokens = (accessToken: string, refreshToken: string) => {
  localStorage.setItem("access_token", accessToken);
  localStorage.setItem("refresh_token", refreshToken);
};

/**
 * Session-based token storage for OIDC mode. Tokens are held in
 * server-side sessions; the SPA only needs to know whether it is
 * authenticated. These helpers read/write a lightweight marker in
 * sessionStorage so the UI can reflect auth state without touching OAuth
 * tokens.
 */
export const getSessionMarker = (): string | null => {
  return sessionStorage.getItem("admin_session_marker");
};

export const setSessionMarker = (value: string) => {
  sessionStorage.setItem("admin_session_marker", value);
};

export const removeSessionMarker = () => {
  sessionStorage.removeItem("admin_session_marker");
};
