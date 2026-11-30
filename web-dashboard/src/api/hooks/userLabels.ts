// Resolve an opaque actor user-id (release.createdBy, job triggers, etc.) to a
// human label. The release/app wire only carries the user id, but the team's
// role bindings expose `{ id, email, displayName }` for each member — so this
// reads that query (the Members screen's key, so the two share one fetch) to
// build an id → label map.
//
// Resolution is best-effort: the bindings list needs `iam.manage`, so it is
// read only for a caller the server grants it, and authors who have since left
// the team won't be present either. Callers fall back to a shortened id in
// those cases.

import { useCallback, useMemo } from "react";

import { useTeamRole } from "../../rbac/useTeamRole";
import { useRoleBindings } from "./iam";

/**
 * Returns a resolver mapping a user id to its display name (or email), or null
 * when the id is unknown / the bindings aren't readable. Pass `teamId` for the
 * active team; the caller supplies its own fallback (e.g. a shortened id).
 */
export function useUserLabel(
  teamId: string,
): (userId: string | null) => string | null {
  // The same gate as every other consumer, so a grant the server has since
  // refused (403/404 on a refetch) stops the request too.
  const canManageMembers = useTeamRole(teamId).can("iam.manage");
  const bindingsQuery = useRoleBindings(teamId, { enabled: canManageMembers });

  const labelsById = useMemo(() => {
    const map = new Map<string, string>();
    for (const binding of bindingsQuery.data ?? []) {
      map.set(binding.user.id, binding.user.displayName ?? binding.user.email);
    }
    return map;
  }, [bindingsQuery.data]);

  return useCallback(
    (userId: string | null) =>
      userId === null ? null : (labelsById.get(userId) ?? null),
    [labelsById],
  );
}
