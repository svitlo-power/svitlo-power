import { ObjectId, ProfileEdit } from "../../schemas";
import { AuthData } from "../../types";

export type ProfileData = {
  userId: ObjectId;
  userName: string;
};

export type UpdateAuthDataPayload = {
  authData: AuthData;
  isRefresh: boolean;
};

export type AuthState = {
  accessToken: string | null;
  refreshToken: string | null;
  authenticated: boolean;
  csrfToken?: string;
  oidcChecked: boolean;
  loading: boolean;
  error?: string;
  profile?: ProfileData;
  editingProfile?: ProfileEdit;
};
