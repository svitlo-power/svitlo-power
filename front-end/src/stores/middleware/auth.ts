import { createListenerMiddleware, PayloadAction } from "@reduxjs/toolkit";
import { AppDispatch, RootState } from "../store";
import {
  removeTokens,
  setAuthorizationHeader,
  setTokens,
  getSessionMarker,
  removeSessionMarker,
} from "../../utils";
import { login } from "../thunks";
import {
  resetAuthData,
  updateAuthData,
  logout,
  setOidcEnabled,
} from "../slices";
import { AuthData } from "../../types";
import { eventsService } from "../../services";
import { UpdateAuthDataPayload } from "../types";

const authMiddleware = createListenerMiddleware();
const startListening = authMiddleware.startListening.withTypes<
  RootState,
  AppDispatch
>();

startListening({
  actionCreator: login.fulfilled,
  effect: ({ payload }: PayloadAction<AuthData>) => {
    setTokens(payload.accessToken!, payload.refreshToken!);
    setAuthorizationHeader(payload.accessToken);
    eventsService.disconnect();
    eventsService.connect(payload.accessToken!);
  },
});

startListening({
  actionCreator: logout,
  effect: async () => {
    removeTokens();
    removeSessionMarker();
    setAuthorizationHeader(null);
    eventsService.disconnect();
    eventsService.connect();
  },
});

startListening({
  actionCreator: updateAuthData,
  effect: async ({ payload }: PayloadAction<UpdateAuthDataPayload>) => {
    setTokens(payload.authData.accessToken!, payload.authData.refreshToken!);
    if (payload.isRefresh) {
      eventsService.disconnect();
      eventsService.connect(payload.authData.accessToken!);
    }
  },
});

startListening({
  actionCreator: resetAuthData,
  effect: async () => {
    removeTokens();
    removeSessionMarker();
    setAuthorizationHeader(null);
  },
});

startListening({
  actionCreator: setOidcEnabled,
  effect: async ({ payload }: PayloadAction<boolean>, api) => {
    if (payload) {
      // In OIDC mode, hydrate auth state from the session marker.
      const marker = getSessionMarker();
      if (marker) {
        const state = api.getState() as RootState;
        if (!state.auth.accessToken) {
          api.dispatch({
            type: "auth/oidcSessionChecked",
            payload: { authenticated: true },
          });
        }
      }
    }
  },
});

export default authMiddleware;
