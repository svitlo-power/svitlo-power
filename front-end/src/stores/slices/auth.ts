import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import { AuthState, ProfileData, UpdateAuthDataPayload } from "../types";
import {
  fetchOidcSession,
  fetchProfile,
  login,
  loginOidc,
  LoginResponse,
} from "../thunks";
import { getAccessToken, getRefreshToken } from "../../utils/tokenStorage";
import { ProfileEdit } from "../../schemas";

const initialAccessToken = getAccessToken();

const initialState: AuthState = {
  accessToken: initialAccessToken,
  refreshToken: getRefreshToken(),
  authenticated: Boolean(initialAccessToken),
  oidcChecked: false,
  loading: false,
};

export const authSlice = createSlice({
  name: "auth",
  initialState,
  reducers: {
    updateAuthData: (
      state,
      { payload }: PayloadAction<UpdateAuthDataPayload>,
    ) => {
      state.accessToken = payload.authData.accessToken;
      state.refreshToken = payload.authData.refreshToken;
      state.authenticated = Boolean(payload.authData.accessToken);
    },
    resetAuthData: (state) => {
      state.accessToken = null;
      state.refreshToken = null;
      state.authenticated = false;
      state.csrfToken = undefined;
    },
    startEditingProfile: (state) => {
      state.editingProfile = {
        userId: state.profile!.userId,
        userName: state.profile!.userName,
      };
    },
    editProfile: (state, { payload }: PayloadAction<ProfileEdit>) => {
      state.profile = payload;
    },
    finishEditingProfile: (state) => {
      delete state.editingProfile;
    },
    logout: (state) => {
      delete state.profile;
      state.accessToken = null;
      state.refreshToken = null;
      state.authenticated = false;
      state.csrfToken = undefined;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(login.pending, (state) => {
        state.loading = true;
      })
      .addCase(
        login.fulfilled,
        (state, { payload }: PayloadAction<LoginResponse>) => {
          state.accessToken = payload!.accessToken;
          state.refreshToken = payload!.refreshToken;
          state.authenticated = Boolean(payload!.accessToken);
          state.oidcChecked = true;
          state.loading = false;
        },
      )
      .addCase(login.rejected, (state, action: PayloadAction<unknown>) => {
        state.loading = false;
        state.error = action.payload as string;
      });
    builder
      .addCase(fetchProfile.pending, (state) => {
        state.loading = true;
      })
      .addCase(
        fetchProfile.fulfilled,
        (state, action: PayloadAction<ProfileData>) => {
          state.profile = action.payload;
          state.loading = false;
        },
      )
      .addCase(fetchProfile.rejected, (state) => {
        state.loading = false;
        delete state.profile;
        state.accessToken = null;
        state.authenticated = false;
      });
    builder
      .addCase(fetchOidcSession.pending, (state) => {
        state.loading = true;
      })
      .addCase(fetchOidcSession.fulfilled, (state, { payload }) => {
        state.loading = false;
        state.oidcChecked = true;
        state.authenticated = payload.authenticated;
        state.csrfToken = payload.csrfToken;
        if (payload.authenticated) {
          state.accessToken = null;
          state.refreshToken = null;
        }
      })
      .addCase(fetchOidcSession.rejected, (state) => {
        state.loading = false;
        state.oidcChecked = true;
        // Transient session/network errors must not log out a valid admin.
      });
    builder
      .addCase(loginOidc.pending, (state) => {
        state.loading = true;
        state.error = undefined;
      })
      .addCase(loginOidc.fulfilled, (state) => {
        state.loading = false;
        state.error = undefined;
      })
      .addCase(loginOidc.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      });
  },
});

export const {
  editProfile,
  updateAuthData,
  resetAuthData,
  startEditingProfile,
  finishEditingProfile,
  logout,
} = authSlice.actions;
export const authReducer = authSlice.reducer;
