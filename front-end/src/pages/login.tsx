import { FC, useEffect } from "react";
import { login } from "../stores/thunks";
import { useAppDispatch, useAppSelector } from "../stores/store";
import { useLocation, useNavigate } from "react-router-dom";
import { Button, PasswordInput, TextInput } from "@mantine/core";
import { useFormHandler } from "../hooks";
import { loginSchema, LoginType } from "../schemas";
import { useLoading } from "../providers";
import { ErrorMessage } from "../components";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  selectAdminUiOidcEnabled,
  selectIsAuthenticated,
} from "../stores/selectors";
import { useTranslation } from "react-i18next";

export const LoginPage: FC = () => {
  const loading = useAppSelector((state) => state.auth.loading);
  const error = useAppSelector((state) => state.auth.error);
  const isAuthenticated = useAppSelector(selectIsAuthenticated);
  const oidcEnabled = useAppSelector(selectAdminUiOidcEnabled);
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { setLoading } = useLoading();
  const { t } = useTranslation();

  const searchParams = new URLSearchParams(location.search);
  const returnUrl = searchParams.get("returnUrl") || "/";
  const oidcInteraction = searchParams.get("oidcInteraction");
  const oidcError = searchParams.get("oidcError");

  useEffect(() => {
    if (isAuthenticated) {
      navigate("/");
    }
  }, [isAuthenticated, navigate]);

  useEffect(() => {
    if (isAuthenticated) {
      navigate(returnUrl.endsWith("notAllowed") ? "/" : returnUrl, {
        replace: true,
      });
    }
  }, [isAuthenticated, returnUrl, navigate]);

  useEffect(() => {
    setLoading(loading);
  }, [loading, setLoading]);

  const changePassword = async (data: LoginType) => {
    dispatch(
      login({
        userName: data.userName,
        password: data.password,
      }),
    );
  };

  const { handleFormSubmit, registerControl, isValid } =
    useFormHandler<LoginType>({
      formKey: "login",
      isEdit: false,
      cleanupAction: () => {},
      fetchDataAction: () => {},
      saveAction: changePassword,
      validationSchema: loginSchema,
      errorFormatter: (error) => t(error),
    });

  if (oidcEnabled && oidcInteraction) {
    const action = `/api/identity/interaction/${encodeURIComponent(
      oidcInteraction,
    )}/login`;
    return (
      <form method="post" action={action}>
        <TextInput
          name="username"
          placeholder={t("userName")}
          required
          autoComplete="username"
          radius="md"
          leftSection={<FontAwesomeIcon icon={"user-md"} />}
        />
        <PasswordInput
          name="password"
          placeholder={t("password")}
          required
          autoComplete="current-password"
          mt="md"
          radius="md"
          leftSection={<FontAwesomeIcon icon={"key"} />}
        />
        <ErrorMessage
          content={oidcError ? t("error.invalidLoginOrPassword") : undefined}
          ta="center"
          size="sm"
        />
        <Button type="submit" fullWidth mt="xl" radius="md">
          {t("logIn")}
        </Button>
      </form>
    );
  }

  if (oidcEnabled) {
    const startOidcLogin = () => {
      const encoded = encodeURIComponent(returnUrl);
      window.location.assign(`/api/auth/oidc/login?returnUrl=${encoded}`);
    };
    return (
      <Button
        type="button"
        fullWidth
        mt="xl"
        radius="md"
        onClick={startOidcLogin}
      >
        {t("logIn")}
      </Button>
    );
  }

  return (
    <form onSubmit={handleFormSubmit}>
      <TextInput
        placeholder={t("userName")}
        required
        radius="md"
        leftSection={<FontAwesomeIcon icon={"user-md"} />}
        {...registerControl("userName")}
      />
      <PasswordInput
        placeholder={t("password")}
        required
        mt="md"
        radius="md"
        leftSection={<FontAwesomeIcon icon={"key"} />}
        {...registerControl("password")}
      />
      <ErrorMessage content={error} ta="center" size="sm" />

      <Button type="submit" fullWidth mt="xl" radius="md" disabled={!isValid}>
        {t("logIn")}
      </Button>
    </form>
  );
};
