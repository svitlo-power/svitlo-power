import { createAsyncThunk } from "@reduxjs/toolkit";
import { BaseResponse, ProfileData } from "../types";
import { AxiosError } from "axios";
import apiClient from "../../utils/apiClient";
import { getErrorMessage } from "../../utils";
import { RootState } from "../store";
import { AuthData } from "../../types";
import { logout } from "../slices";
import { removeSessionMarker } from "../../utils/tokenStorage";

export const fetchProfile = createAsyncThunk(
  "auth/fetchProfile",
  async (_, { rejectWithValue }) => {
    try {
      const response = await apiClient.get<ProfileData>("/auth/profile");
      return response.data;
    } catch (error: unknown) {
      return rejectWithValue(getErrorMessage(error));
    }
  },
);

export const saveProfile = createAsyncThunk(
  "auth/saveProfile",
  async (_, { dispatch, getState, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const profile = state.auth.profile;
      await apiClient.post("/auth/saveProfile", profile);
      dispatch(logout());
    } catch (error: unknown) {
      return rejectWithValue(
        getErrorMessage(error) || "Failed to save profile",
      );
    }
  },
);

export const requestPasswordReset = createAsyncThunk<string, string>(
  "auth/startPasswordReset",
  async (userName: string, { fulfillWithValue, rejectWithValue }) => {
    try {
      const response = await apiClient.post("/auth/startPasswordChange", {
        userName,
      });
      const token = response.data.resetToken;
      return fulfillWithValue(token);
    } catch (error: unknown) {
      return rejectWithValue(
        getErrorMessage(error, "Failed to request password reset"),
      );
    }
  },
);

export const cancelPasswordReset = createAsyncThunk<void, string>(
  "auth/cancelPasswordReset",
  async (userName: string, { fulfillWithValue, rejectWithValue }) => {
    try {
      const response = await apiClient.post("/auth/cancelPasswordChange", {
        userName,
      });
      const token = response.data.resetToken;
      return fulfillWithValue(token);
    } catch (error: unknown) {
      return rejectWithValue(
        getErrorMessage(error, "Failed to request password reset"),
      );
    }
  },
);

export type ChangePasswordRequest = {
  resetToken: string;
  newPassword: string;
};

export const changePassword = createAsyncThunk<void, ChangePasswordRequest>(
  "auth/changePassword",
  async (request: ChangePasswordRequest, { dispatch, rejectWithValue }) => {
    try {
      await apiClient.post("/auth/changePassword", request);
      dispatch(logout());
    } catch (error: unknown) {
      if (error instanceof AxiosError) {
        return rejectWithValue(error.response?.data?.detail);
      }
      return rejectWithValue(
        getErrorMessage(error) || "Failed change password",
      );
    }
  },
);

export type LoginRequest = {
  userName: string;
  password: string;
};

export type LoginResponse = BaseResponse &
  AuthData & {
    detail?: string;
  };

export const login = createAsyncThunk<LoginResponse, LoginRequest>(
  "auth/login",
  async (request, { fulfillWithValue, rejectWithValue }) => {
    try {
      const response = await apiClient.post<LoginResponse>(
        "/auth/login",
        request,
      );
      return fulfillWithValue(response.data);
    } catch (error: unknown) {
      if (error instanceof AxiosError) {
        return rejectWithValue(error.response?.data?.detail);
      }
      return rejectWithValue(getErrorMessage(error));
    }
  },
);

/**
 * OIDC login: redirect to the BFF authorization endpoint. The BFF handles
 * PKCE and the callback; on success it sets the session cookie and redirects
 * back to the SPA.
 */
export const oidcLogin = createAsyncThunk<void, { returnUrl?: string }>(
  "auth/oidcLogin",
  async ({ returnUrl = "/" }) => {
    window.location.href = `/api/auth/oidc/authorize?returnUrl=${encodeURIComponent(returnUrl)}`;
  },
);

/**
 * Check whether the current session is authenticated via the BFF session
 * endpoint. Used in OIDC mode to hydrate auth state on page load.
 */
export const checkOidcSession = createAsyncThunk<
  { authenticated: boolean; userName?: string; userId?: string },
  void
>("auth/checkOidcSession", async () => {
  const response = await apiClient.get<{
    authenticated: boolean;
    userName?: string;
    userId?: string;
  }>("/auth/oidc/session");
  return response.data;
});

/**
 * OIDC logout: call the BFF logout endpoint to revoke tokens and invalidate
 * the session server-side.
 */
export const oidcLogout = createAsyncThunk<void, void>(
  "auth/oidcLogout",
  async (_, { dispatch }) => {
    try {
      await apiClient.post("/auth/oidc/logout");
    } catch {
      // Best-effort; always clear local state.
    } finally {
      dispatch(logout());
      removeSessionMarker();
    }
  },
);
