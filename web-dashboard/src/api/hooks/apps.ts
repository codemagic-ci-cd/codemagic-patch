import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { authenticatedRequest, createIdempotencyKey } from "../client";
import type {
  AppCreateBody,
  AppTransferBody,
  AppUpdateBody,
} from "../types";
import {
  fromAppWire,
  fromAppWithDeploymentsWireResponse,
  type AppWithDeploymentsWireResponse,
  type AppWireResponse,
  type AppsListWireResponse,
} from "../wire";
import { deploymentKeys } from "./deployments";

export const appKeys = {
  all: ["apps"] as const,
  list: (teamId: string) => [...appKeys.all, "list", teamId] as const,
  detail: (appId: string) => [...appKeys.all, "detail", appId] as const,
};

export function useApps(teamId: string) {
  return useQuery({
    queryKey: appKeys.list(teamId),
    queryFn: async ({ signal }) => {
      const { apps } = await authenticatedRequest<AppsListWireResponse>({
        method: "GET",
        path: `/teams/${encodeURIComponent(teamId)}/apps`,
        signal,
      });
      return apps.map(fromAppWire);
    },
  });
}

export function useApp(appId: string) {
  return useQuery({
    queryKey: appKeys.detail(appId),
    queryFn: async ({ signal }) => {
      const { app } = await authenticatedRequest<AppWireResponse>({
        method: "GET",
        path: `/apps/${encodeURIComponent(appId)}`,
        signal,
      });
      return fromAppWire(app);
    },
  });
}

/**
 * `POST /v1/apps` (`app.create`) — returns the full envelope because the
 * UI surfaces the auto-created Staging + Production deployments alongside
 * the app. 409 `app-conflict` propagates for inline display.
 */
export function useCreateApp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AppCreateBody) =>
      authenticatedRequest<AppWithDeploymentsWireResponse>({
        method: "POST",
        path: "/apps",
        body,
        idempotencyKey: createIdempotencyKey(),
      }).then(fromAppWithDeploymentsWireResponse),
    onSuccess: async ({ app }) => {
      await queryClient.invalidateQueries({
        queryKey: appKeys.list(app.teamId),
      });
    },
  });
}

export interface AppUpdateVariables {
  appId: string;
  /** At least one of `name` / `require_code_signing`. */
  body: AppUpdateBody;
}

export function useUpdateApp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ appId, body }: AppUpdateVariables) => {
      const { app } = await authenticatedRequest<AppWireResponse>({
        method: "PATCH",
        path: `/apps/${encodeURIComponent(appId)}`,
        body,
      });
      return fromAppWire(app);
    },
    onSuccess: async (app) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: appKeys.detail(app.id) }),
        queryClient.invalidateQueries({ queryKey: appKeys.list(app.teamId) }),
      ]);
    },
  });
}

export interface AppDeleteVariables {
  appId: string;
  /** Needed for list invalidation — `DELETE` returns 204 with no body. */
  teamId: string;
}

export function useDeleteApp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ appId }: AppDeleteVariables) =>
      authenticatedRequest<void>({
        method: "DELETE",
        path: `/apps/${encodeURIComponent(appId)}`,
      }),
    onSuccess: async (_data, { appId, teamId }) => {
      // The app is gone: drop its cached detail + deployment list instead of
      // invalidating them (a refetch would just 404), then refresh the team list.
      queryClient.removeQueries({ queryKey: appKeys.detail(appId) });
      queryClient.removeQueries({ queryKey: deploymentKeys.list(appId) });
      await queryClient.invalidateQueries({ queryKey: appKeys.list(teamId) });
    },
  });
}

export interface AppTransferVariables {
  appId: string;
  /** Destination team as `{ team_id }`; same-team transfer is a server 400. */
  body: AppTransferBody;
}

/** Transfers require an idempotency key and create access on the destination team. */
export function useTransferApp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ appId, body }: AppTransferVariables) =>
      authenticatedRequest<AppWithDeploymentsWireResponse>({
        method: "POST",
        path: `/apps/${encodeURIComponent(appId)}/transfer`,
        body,
        idempotencyKey: createIdempotencyKey(),
      }).then(fromAppWithDeploymentsWireResponse),
    onSuccess: async ({ app }) => {
      // The app left the source team's list and joined the destination's,
      // and its deployments carry the new teamId. The source team id is not
      // in the response, so invalidate the whole apps domain.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: appKeys.all }),
        queryClient.invalidateQueries({ queryKey: deploymentKeys.list(app.id) }),
      ]);
    },
  });
}
