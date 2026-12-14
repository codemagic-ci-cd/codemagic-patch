// Per-team RBAC gating for the current user. The server answers what the
// caller may do on the team (`GET /v1/teams/:teamId/access`, through
// useTeamAccess) and `can()` reads its `permissions`; the dashboard keeps no
// role matrix of its own, so a custom role or a managed-instance grant gates
// the same way the server decides. The server stays the final authority on
// every mutation; this only decides which controls to offer.
//
// On an app's pages, pass its `appId`: `can()` then also grants what the
// caller's role on that one app grants (`access.apps`), so a member with a
// developer role on one app can release there without a team role.
//
// A failed access read is not a "no": `can()` answers false, and `error`
// carries the failure so a screen that is entirely gated (Members, Webhooks)
// shows it with a retry instead of a permission notice.

import { useCallback, useMemo } from "react";

import { useTeamAccess } from "../api/hooks/teams";
import type { ControlPlaneAction } from "../model/permissions";

export interface TeamRoleResult {
  /** True while the access read is in flight. */
  isLoading: boolean;
  /**
   * True once the server answered what the caller may do. A "Requires
   * {role}" hint shows only then: while loading, and after a failed read,
   * a disabled control is not a role's denial.
   */
  resolved: boolean;
  /**
   * Why nothing is granted: the server's refusal (403/404), or a failed read
   * when there is no answer yet. Null while loading and while access is
   * granted, including through a later failed refetch.
   */
  error: Error | null;
  /** Reads the access again, for the retry of an error state. */
  retry(): void;
  /**
   * Whether the server grants `action` on the team (or, given an `appId`, on
   * that app of it); false until it says so.
   */
  can(action: ControlPlaneAction): boolean;
}

export function useTeamRole(teamId: string, appId?: string): TeamRoleResult {
  const accessQuery = useTeamAccess(teamId);
  const { refetch } = accessQuery;

  // The last answer decides: granted access (kept through a later failed
  // refetch), or the server's refusal (403/404, which grants nothing and is
  // shown as the error). With no answer yet, a failed read is the error.
  const read = accessQuery.data;
  const access = read?.kind === "granted" ? read.access : undefined;
  const error: Error | null =
    read?.kind === "denied"
      ? read.error
      : read === undefined && accessQuery.isError
        ? accessQuery.error
        : null;
  const permissions = useMemo(() => {
    const granted = new Set<string>(access?.permissions ?? []);
    const app =
      appId === undefined
        ? undefined
        : access?.apps.find((candidate) => candidate.appId === appId);
    for (const action of app?.permissions ?? []) {
      granted.add(action);
    }
    return granted;
  }, [access, appId]);
  const can = useCallback(
    (action: ControlPlaneAction) => permissions.has(action),
    [permissions],
  );
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);

  return {
    isLoading: accessQuery.isPending && accessQuery.fetchStatus !== "idle",
    resolved: access !== undefined,
    error,
    retry,
    can,
  };
}
