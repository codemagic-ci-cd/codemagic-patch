import { Navigate, Outlet, useLocation } from "react-router";

import { useSession } from "./AuthProvider";

export function RequireAuth() {
  const { bootStatus, isAuthenticated } = useSession();
  const location = useLocation();

  if (bootStatus === "restoring") {
    // Layout-only inline centering until the design system lands.
    return (
      <div
        role="status"
        className="flex min-h-screen items-center justify-center"
      >
        Restoring session…
      </div>
    );
  }

  if (!isAuthenticated) {
    const returnTo = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?returnTo=${returnTo}`} replace />;
  }

  return <Outlet />;
}
