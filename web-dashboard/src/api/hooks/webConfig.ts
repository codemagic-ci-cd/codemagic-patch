// Login and consent share the provider configuration for the session.

import { useQuery } from "@tanstack/react-query";

import { fetchWebConfig } from "../../auth/webConfig";

export const webConfigKeys = {
  all: ["auth", "web-config"] as const,
};

/** Consent treats a failed config read as unavailable. */
export function useWebConfig(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: webConfigKeys.all,
    queryFn: fetchWebConfig,
    // The SPA caches the provider config for the session.
    staleTime: Infinity,
    enabled: options?.enabled ?? true,
  });
}
