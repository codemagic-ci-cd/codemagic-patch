import { createBrowserRouter, Navigate } from "react-router";

import { useTeams } from "./api/hooks/teams";
import { RequireAuth } from "./auth/RequireAuth";
import { AppShell } from "./components/shell/AppShell";
import { ErrorState } from "./components/ui/ErrorState";
import { Skeleton } from "./components/ui/Skeleton";
import { readLastTeamId } from "./components/shell/lastTeam";
import { resolveHomeTeamId } from "./components/shell/teamResolution";
import { AppDetailPage } from "./pages/AppDetailPage";
import { AppsPage } from "./pages/AppsPage";
import { CallbackPage } from "./pages/CallbackPage";
import { CliAuthorizePage } from "./pages/CliAuthorizePage";
import { DeploymentDetailPage } from "./pages/DeploymentDetailPage";
import { LocalConsentPage } from "./pages/LocalConsentPage";
import { LoginPage } from "./pages/LoginPage";
import { ConnectorsPage } from "./pages/ConnectorsPage";
import { MembersPage } from "./pages/MembersPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ProfilePage } from "./pages/ProfilePage";
import { ReleaseDetailPage } from "./pages/ReleaseDetailPage";
import { ServerStatusPage } from "./pages/ServerStatusPage";
import { TeamMauPage } from "./pages/TeamMauPage";
import { TeamOverviewPage } from "./pages/TeamOverviewPage";
import { TokensPage } from "./pages/TokensPage";

/** A remembered team can disappear after a database reset or revoked membership. */
function HomeRedirect() {
  const teamsQuery = useTeams();

  if (teamsQuery.isPending) {
    return (
      <div className="mx-auto w-full max-w-[var(--maxw)] p-7" role="status" aria-label="Loading">
        <Skeleton width="40%" variant="line" />
        <Skeleton width="100%" height={120} className="mt-4" />
      </div>
    );
  }

  if (teamsQuery.isError) {
    return (
      <div className="mx-auto w-full max-w-[var(--maxw)] p-7">
        <ErrorState
          error={teamsQuery.error}
          onRetry={() => void teamsQuery.refetch()}
        />
      </div>
    );
  }

  const targetTeamId = resolveHomeTeamId(teamsQuery.data, readLastTeamId());
  if (targetTeamId === null) {
    return (
      <div className="mx-auto w-full max-w-[var(--maxw)] p-7 text-[14px] text-fg-2">
        No team is provisioned for your account yet. Contact your administrator.
      </div>
    );
  }

  return <Navigate to={`/teams/${targetTeamId}/apps`} replace />;
}

export const router = createBrowserRouter([
  // Public routes (the only unauthenticated ones).
  { path: "/login", element: <LoginPage /> },
  // Local evaluation consent page — the same-origin authorize target when
  // web-config reports mode "local-dev"; a standalone 404 otherwise (the
  // route ships inert in production bundles).
  { path: "/login/oauth/authorize", element: <LocalConsentPage /> },
  { path: "/auth/callback", element: <CallbackPage /> },

  // Guarded: RequireAuth gate → AppShell chrome → routed screens.
  {
    element: <RequireAuth />,
    children: [
      // CLI loopback approve page: session-gated but chrome-less — the
      // visitor is mid-sign-in from some CLI, not navigating the dashboard.
      // RequireAuth's returnTo encoding preserves the port/code_challenge/
      // state query across the sign-in round-trip.
      { path: "cli/authorize", element: <CliAuthorizePage /> },
      {
        element: <AppShell />,
        children: [
          { index: true, element: <HomeRedirect /> },
          {
            path: "teams/:teamId",
            children: [
              { index: true, element: <TeamOverviewPage /> },
              { path: "apps", element: <AppsPage /> },
              { path: "apps/:appId", element: <AppDetailPage /> },
              { path: "apps/:appId/deployments/:depId", element: <DeploymentDetailPage /> },
              { path: "apps/:appId/deployments/:depId/releases/:releaseId", element: <ReleaseDetailPage /> },
              { path: "members", element: <MembersPage /> },
              { path: "connectors", element: <ConnectorsPage /> },
              { path: "webhooks", element: <Navigate to="../connectors" replace /> },
            ],
          },
          { path: "account/tokens", element: <TokensPage /> },
          { path: "account/profile", element: <ProfilePage /> },
          { path: "account/team-usage", element: <TeamMauPage /> },
          { path: "account/server", element: <ServerStatusPage /> },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);
