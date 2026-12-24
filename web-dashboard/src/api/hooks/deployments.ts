import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { authenticatedRequest, createIdempotencyKey } from "../client";
import type {
  DeploymentCreateBody,
  DeploymentUpdateBody,
} from "../types";
import {
  fromDeploymentClearWireResponse,
  fromDeploymentWire,
  type DeploymentClearWireResponse,
  type DeploymentWireResponse,
  type DeploymentsListWireResponse,
} from "../wire";

export const deploymentKeys = {
  all: ["deployments"] as const,
  list: (appId: string) => [...deploymentKeys.all, "list", appId] as const,
};

/** Detail views must select from this list because the API has no single-deployment GET. */
export function deploymentsQueryOptions(appId: string) {
  return queryOptions({
    queryKey: deploymentKeys.list(appId),
    queryFn: async ({ signal }) => {
      const { deployments } = await authenticatedRequest<DeploymentsListWireResponse>({
        method: "GET",
        path: `/apps/${encodeURIComponent(appId)}/deployments`,
        signal,
      });
      return deployments.map(fromDeploymentWire);
    },
  });
}

export function useDeployments(appId: string) {
  return useQuery(deploymentsQueryOptions(appId));
}

export interface DeploymentCreateVariables {
  appId: string;
  body: DeploymentCreateBody;
}

/** The creation dialog needs the returned deployment key. */
export function useCreateDeployment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ appId, body }: DeploymentCreateVariables) => {
      const { deployment } = await authenticatedRequest<DeploymentWireResponse>({
        method: "POST",
        path: `/apps/${encodeURIComponent(appId)}/deployments`,
        body,
        idempotencyKey: createIdempotencyKey(),
      });
      return fromDeploymentWire(deployment);
    },
    onSuccess: async (deployment) => {
      await queryClient.invalidateQueries({
        queryKey: deploymentKeys.list(deployment.appId),
      });
    },
  });
}

export interface DeploymentUpdateVariables {
  deploymentId: string;
  body: DeploymentUpdateBody;
}

/**
 * `PATCH /v1/deployments/:deploymentId` — rename (`deployment.manage`, plus
 * `app.manage` for a protected deployment), auto-disable or `protected` (`app.manage`).
 */
export function useUpdateDeployment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ deploymentId, body }: DeploymentUpdateVariables) => {
      const { deployment } = await authenticatedRequest<DeploymentWireResponse>({
        method: "PATCH",
        path: `/deployments/${encodeURIComponent(deploymentId)}`,
        body,
      });
      return fromDeploymentWire(deployment);
    },
    onSuccess: async (deployment) => {
      await queryClient.invalidateQueries({
        queryKey: deploymentKeys.list(deployment.appId),
      });
    },
  });
}

/** Kept as the rename call site's name. */
export const useRenameDeployment = useUpdateDeployment;

export type DeploymentRenameVariables = DeploymentUpdateVariables;

export interface DeploymentDeleteVariables {
  deploymentId: string;
  /** Needed for list invalidation — `DELETE` returns 204 with no body. */
  appId: string;
}

/**
 * `DELETE /v1/deployments/:deploymentId` (`deployment.manage`, plus `app.manage`
 * for a protected deployment) — 409 `active-release-job` propagates.
 */
export function useDeleteDeployment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ deploymentId }: DeploymentDeleteVariables) =>
      authenticatedRequest<void>({
        method: "DELETE",
        path: `/deployments/${encodeURIComponent(deploymentId)}`,
      }),
    onSuccess: async (_data, { appId }) => {
      await queryClient.invalidateQueries({
        queryKey: deploymentKeys.list(appId),
      });
    },
  });
}

export interface DeploymentClearVariables {
  deploymentId: string;
}

/** Clearing releases also invalidates the deployment's history and metrics. */
export function useClearDeployment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ deploymentId }: DeploymentClearVariables) =>
      authenticatedRequest<DeploymentClearWireResponse>({
        method: "POST",
        path: `/deployments/${encodeURIComponent(deploymentId)}/clear`,
      }).then(fromDeploymentClearWireResponse),
    onSuccess: async ({ deployment }) => {
      await queryClient.invalidateQueries({
        queryKey: deploymentKeys.list(deployment.appId),
      });
    },
  });
}
