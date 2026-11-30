// TanStack Query binding for the client download origin.
// `GET /v1/sdk-config` is authenticated but otherwise unscoped — any signed-in
// user can read `CodemagicPatchDownloadBaseUrl` (the server's PUBLIC_BASE_URL;
// not a secret) and the API URL the operator published (`PUBLIC_API_URL`).

import { useQuery } from "@tanstack/react-query";

import { apiServerUrl } from "../../lib/cliSnippet";
import { authenticatedRequest } from "../client";

export interface SdkConfig {
  /** null when the operator set none, or the server predates the field. */
  apiUrl: string | null;
  downloadBaseUrl: string;
}

interface SdkConfigWire {
  // Absent from a server that predates `PUBLIC_API_URL`.
  api_url?: string | null;
  download_base_url: string;
}

export const sdkConfigKeys = {
  all: ["sdk-config"] as const,
  detail: () => [...sdkConfigKeys.all, "detail"] as const,
};

/** `GET /v1/sdk-config` — public client download origin for this server. */
export function useSdkConfig() {
  return useQuery({
    queryKey: sdkConfigKeys.detail(),
    queryFn: async ({ signal }) => {
      const wire = await authenticatedRequest<SdkConfigWire>({
        method: "GET",
        path: "/sdk-config",
        signal,
      });
      return {
        apiUrl: wire.api_url ?? null,
        downloadBaseUrl: wire.download_base_url,
      } satisfies SdkConfig;
    },
    staleTime: 5 * 60_000,
  });
}

/**
 * The API URL to print for a CLI or SDK user. Falls back to the browser
 * origin while sdk-config is loading or has failed, so a snippet never waits.
 */
export function useApiServerUrl(): string {
  return apiServerUrl(useSdkConfig().data?.apiUrl);
}
