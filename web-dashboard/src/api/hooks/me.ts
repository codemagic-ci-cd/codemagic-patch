import { useQuery } from "@tanstack/react-query";

import { authenticatedRequest } from "../client";
import { fromUserWire, type MeWireResponse } from "../wire";

export const meKeys = {
  all: ["me"] as const,
};

/**
 * Identity-level provider the local evaluation stack's fake identity provider
 * records on every account (server: localDevAuthAdapters.LOCAL_DEV_PROVIDER) —
 * the audit-trail contract dashboard-local-login-smoke.sh asserts.
 */
const LOCAL_DEV_PROVIDER = "local-dev";

export function useMe() {
  return useQuery({
    queryKey: meKeys.all,
    queryFn: async ({ signal }) => {
      const { user } = await authenticatedRequest<MeWireResponse>({
        method: "GET",
        path: "/users/me",
        signal,
      });
      return fromUserWire(user);
    },
  });
}

/**
 * Treat unknown identity as non-local for display only. Never use this flag to authorize
 * access.
 */
export function useIsLocalDevSession(): boolean {
  const meQuery = useMe();

  return meQuery.data?.oauthProvider === LOCAL_DEV_PROVIDER;
}
