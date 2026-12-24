import { createSelector } from "@reduxjs/toolkit";
import { RootState } from "../store";
import { AuthData } from "../../types";

const selectAuth = (state: RootState) => state.auth;

export const authDataSelector = createSelector(
  [selectAuth],
  (auth) =>
    ({
      accessToken: auth.accessToken,
      refreshToken: auth.refreshToken,
    }) as AuthData,
);

export const selectIsAuthenticated = createSelector(
  [selectAuth],
  (auth) => auth.authenticated || Boolean(auth.accessToken),
);

export const selectOidcChecked = createSelector(
  [selectAuth],
  (auth) => auth.oidcChecked,
);

export const selectCsrfToken = createSelector(
  [selectAuth],
  (auth) => auth.csrfToken,
);
