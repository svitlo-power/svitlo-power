import { createAsyncThunk } from "@reduxjs/toolkit";
import { BaseResponse, ProfileData } from "../types";
import { AxiosError } from "axios";
import apiClient from "../../utils/apiClient";
import { getErrorMessage } from "../../utils";
import { RootState } from "../store";
import { AuthData } from "../../types";
import { logout } from "../slices";
import { removeTokens } from "../../utils/tokenStorage";

export type OidcSessionResponse = {
  authenticated: boolean;
  csrfToken?: string;
  sub?: string;
};

export const fetchOidcSession = createAsyncThunk<OidcSessionResponse>(
  "auth/fetchOidcSession",
  async (_, { rejectWithValue }) => {
    try {
      const response =
        await apiClient.get<OidcSessionResponse>("/auth/oidc/session");
      if (response.data.authenticated) {
        removeTokens();
      }
      return response.data;
    } catch (error: unknown) {
      return rejectWithValue(getErrorMessage(error));
    }
  },
);

export const logoutOidc = createAsyncThunk(
  "auth/logoutOidc",
  async (_, { dispatch }) => {
    let endSessionUrl: string | undefined;
    try {
      const response = await apiClient.post<{
        success: boolean;
        endSessionUrl?: string;
      }>("/auth/oidc/logout");
      endSessionUrl = response.data?.endSessionUrl;
    } catch {
      // Clearing the local session still happens even if revocation fails.
    }
    dispatch(logout());
    if (endSessionUrl) {
      window.location.assign(endSessionUrl);
    }
  },
);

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

export const loginOidc = createAsyncThunk<void, LoginRequest>(
  "auth/loginOidc",
  async (request, { dispatch, rejectWithValue }) => {
    try {
      await apiClient.post("/auth/oidc/login", request);
      await dispatch(fetchOidcSession()).unwrap();
    } catch (error: unknown) {
      if (error instanceof AxiosError) {
        return rejectWithValue(
          error.response?.data?.detail || "Invalid user name or password",
        );
      }
      return rejectWithValue(getErrorMessage(error));
    }
  },
);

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
