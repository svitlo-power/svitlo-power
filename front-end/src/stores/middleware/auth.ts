import { createListenerMiddleware, PayloadAction } from "@reduxjs/toolkit";
import { AppDispatch, RootState } from "../store";
import { removeTokens, setAuthorizationHeader, setTokens } from "../../utils";
import { fetchOidcSession, login } from "../thunks";
import { resetAuthData, updateAuthData, logout } from "../slices";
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
    setAuthorizationHeader(null);
  },
});

startListening({
  actionCreator: fetchOidcSession.fulfilled,
  effect: async ({ payload }) => {
    if (payload.authenticated) {
      removeTokens();
      setAuthorizationHeader(null);
    }
    // Anonymous visitors keep receiving public live events.
    eventsService.reconnect(undefined);
  },
});

export default authMiddleware;
