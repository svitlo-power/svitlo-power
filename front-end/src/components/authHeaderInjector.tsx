import { FC, useEffect } from "react";
import { useAppDispatch, useAppSelector } from "../stores/store";
import apiClient from "../utils/apiClient";
import { resetAuthData, updateAuthData } from "../stores/slices";
import { AuthData } from "../types";
import {
  authDataSelector,
  selectAdminUiOidcEnabled,
  selectCsrfToken,
} from "../stores/selectors";
import axios from "axios";

const SAFE_METHODS = ["get", "head", "options"];

export const AuthHeaderInjector: FC = () => {
  const dispatch = useAppDispatch();
  const authData = useAppSelector(authDataSelector);
  const oidcEnabled = useAppSelector(selectAdminUiOidcEnabled);
  const csrfToken = useAppSelector(selectCsrfToken);

  const refreshToken = async (authData: AuthData): Promise<AuthData | null> => {
    try {
      const response = await axios.post("api/auth/refresh", null, {
        headers: {
          Authorization: `Bearer ${authData.refreshToken}`,
        },
      });
      return response.data;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    const requestInterceptor = apiClient.interceptors.request.use(
      async (config) => {
        if (oidcEnabled) {
          const method = (config.method ?? "get").toLowerCase();
          if (!SAFE_METHODS.includes(method) && csrfToken) {
            config.headers["X-CSRF-Token"] = csrfToken;
          }
          return config;
        }
        if (authData.accessToken && !config.headers.Authorization) {
          config.headers.Authorization = `Bearer ${authData.accessToken}`;
        }
        return config;
      },
    );

    const responseInterceptor = apiClient.interceptors.response.use(
      (response) => response,
      async (error) => {
        if (
          oidcEnabled &&
          error.response?.status === 403 &&
          !error.config?._csrfRetry
        ) {
          try {
            const session = await apiClient.get<{ csrfToken?: string }>(
              "/auth/oidc/session",
            );
            const freshToken = session.data?.csrfToken;
            if (freshToken && error.config?.headers) {
              error.config._csrfRetry = true;
              error.config.headers["X-CSRF-Token"] = freshToken;
              return apiClient.request(error.config);
            }
          } catch {
            // Fall through to the normal 403 error.
          }
        }
        if (error.response && error.response.status === 401) {
          if (oidcEnabled) {
            dispatch(resetAuthData());
            return Promise.reject(error);
          }
          if (authData.refreshToken && authData.accessToken) {
            try {
              const refreshResult = await refreshToken(authData);
              if (refreshResult && refreshResult.accessToken) {
                error.config.headers.Authorization = `Bearer ${refreshResult.accessToken}`;
                dispatch(
                  updateAuthData({ authData: refreshResult, isRefresh: true }),
                );
                return apiClient.request(error.config);
              }

              dispatch(resetAuthData());
              return Promise.reject(error);
            } catch (refreshError) {
              dispatch(resetAuthData());
              throw refreshError;
            }
          } else {
            dispatch(resetAuthData());
          }
        }
        return Promise.reject(error);
      },
    );

    return () => {
      apiClient.interceptors.request.eject(requestInterceptor);
      apiClient.interceptors.response.eject(responseInterceptor);
    };
  }, [authData, csrfToken, oidcEnabled, dispatch]);

  return null;
};
