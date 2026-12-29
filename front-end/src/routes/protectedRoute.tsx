import { Navigate } from "react-router-dom";
import { useAppSelector } from "../stores/store";
import { AuthenticatedLayout } from "../layouts/authenticatedLayout";
import { PageHeaderContentProvider } from "../providers";
import { selectIsAuthenticated } from "../stores/selectors";

export const ProtectedRoute = () => {
  const isAuthenticated = useAppSelector(selectIsAuthenticated);

  if (!isAuthenticated) {
    return (
      <Navigate
        to={`/login?returnUrl=${encodeURIComponent(location.pathname)}`}
      />
    );
  }

  return (
    <PageHeaderContentProvider>
      <AuthenticatedLayout />
    </PageHeaderContentProvider>
  );
};
