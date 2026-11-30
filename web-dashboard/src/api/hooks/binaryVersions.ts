import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";

import { authenticatedRequest } from "../client";
import type { BinaryVersionRemoveResponse } from "../types";
import {
  fromBinaryVersionRemoveWireResponse,
  fromBinaryVersionsListWireResponse,
  type BinaryVersionRemoveWireResponse,
  type BinaryVersionsListWireResponse,
} from "../wire";
import { binaryVersionKeys, releaseKeys } from "./releases";

export { binaryVersionKeys };

/** `GET /v1/deployments/:deploymentId/binary-versions` (`release.view`). */
export function useBinaryVersions(deploymentId: string) {
  const query = useQuery({
    queryKey: binaryVersionKeys.list(deploymentId),
    queryFn: async ({ signal }) => {
      const wire = await authenticatedRequest<BinaryVersionsListWireResponse>({
        method: "GET",
        path: `/deployments/${encodeURIComponent(deploymentId)}/binary-versions`,
        signal,
      });
      return fromBinaryVersionsListWireResponse(wire).binaryVersions;
    },
    // The card hands out a CLI command; coming back from the terminal shows its result.
    refetchOnWindowFocus: "always",
  });

  // The option above follows `visibilitychange` only, which does not fire when
  // the dashboard stayed visible next to the terminal.
  const { refetch } = query;
  useEffect(() => {
    const onFocus = () => {
      void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [refetch]);

  return query;
}

/** Dry-run `DELETE /v1/deployments/:deploymentId/binary-versions/:binaryVersion?dry_run=true`. */
export async function previewBinaryVersionRemoval(
  deploymentId: string,
  binaryVersion: string,
  signal?: AbortSignal,
): Promise<BinaryVersionRemoveResponse> {
  const wire = await authenticatedRequest<BinaryVersionRemoveWireResponse>({
    method: "DELETE",
    path: `/deployments/${encodeURIComponent(deploymentId)}/binary-versions/${encodeURIComponent(binaryVersion)}?dry_run=true`,
    signal,
  });
  return fromBinaryVersionRemoveWireResponse(wire);
}

export interface BinaryVersionRemoveVariables {
  deploymentId: string;
  binaryVersion: string;
  previewToken?: string;
}

/** `DELETE /v1/deployments/:deploymentId/binary-versions/:binaryVersion` (`release.deploy`). */
export function useRemoveBinaryVersion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      deploymentId,
      binaryVersion,
      previewToken,
    }: BinaryVersionRemoveVariables) => {
      const query =
        previewToken !== undefined
          ? `?preview_token=${encodeURIComponent(previewToken)}`
          : "";
      const wire = await authenticatedRequest<BinaryVersionRemoveWireResponse>({
        method: "DELETE",
        path: `/deployments/${encodeURIComponent(deploymentId)}/binary-versions/${encodeURIComponent(binaryVersion)}${query}`,
      });
      return fromBinaryVersionRemoveWireResponse(wire);
    },
    onSuccess: async (_data, { deploymentId }) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: binaryVersionKeys.list(deploymentId),
        }),
        queryClient.invalidateQueries({
          queryKey: releaseKeys.all,
        }),
      ]);
    },
  });
}
