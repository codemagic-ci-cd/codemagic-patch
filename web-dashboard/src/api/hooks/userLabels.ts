// Resolve actor IDs only when the caller can read team bindings.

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
