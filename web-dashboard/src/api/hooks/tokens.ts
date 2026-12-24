import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { clearSession } from "../../auth/credentialStore";
import { authenticatedRequest } from "../client";
import { HttpProblemError } from "../problem";
import type { ApiTokenCreateBody } from "../types";
import {
  fromApiTokenCreateWireResponse,
  fromApiTokenWire,
  type ApiTokenCreateWireResponse,
  type ApiTokensListWireResponse,
  type RevokeAllCredentialsWireResponse,
} from "../wire";

export const apiTokenKeys = {
  all: ["api-tokens"] as const,
  list: () => [...apiTokenKeys.all, "list"] as const,
};

export function useApiTokens() {
  return useQuery({
    queryKey: apiTokenKeys.list(),
    queryFn: async ({ signal }) => {
      const { api_tokens: apiTokens } =
        await authenticatedRequest<ApiTokensListWireResponse>({
        method: "GET",
        path: "/auth/tokens",
        signal,
      });
      return apiTokens.map(fromApiTokenWire);
    },
  });
}

/** Omit expiry for a non-expiring token. */
export function useCreateApiToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ApiTokenCreateBody) =>
      authenticatedRequest<ApiTokenCreateWireResponse>({
        method: "POST",
        path: "/auth/tokens",
        body,
      }).then(fromApiTokenCreateWireResponse),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: apiTokenKeys.list() });
    },
  });
}

/** Revoking all credentials ends the current session too. */
export function useRevokeAllCredentials(callbacks: {
  /** A confirmed response. The session is cleared; the route guard takes over. */
  onRevoked: () => void;
  /** A 401: the sign-in had ended before the request; nothing is known to have been revoked. */
  onSessionEnded: () => void;
}) {
  return useMutation({
    mutationFn: () =>
      authenticatedRequest<RevokeAllCredentialsWireResponse>({
        method: "POST",
        path: "/auth/credentials/revoke-all",
      }).then((response) => ({
        revokedApiTokenCount: response.revoked_api_token_count,
        revokedSessionCount: response.revoked_session_count,
      })),
    // These run even after the calling page has unmounted, which clearing
    // the session causes through the route guard; callbacks passed to
    // `mutate()` would not.
    onSuccess: () => {
      clearSession();
      callbacks.onRevoked();
    },
    onError: (error) => {
      if (isSessionEnded(error)) {
        callbacks.onSessionEnded();
      }
    },
  });
}

/** The request was refused because this sign-in had already ended. */
export function isSessionEnded(error: unknown): boolean {
  return error instanceof HttpProblemError && error.status === 401;
}

export function useRevokeApiToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tokenId: string) =>
      authenticatedRequest<void>({
        method: "DELETE",
        path: `/auth/tokens/${encodeURIComponent(tokenId)}`,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: apiTokenKeys.list() });
    },
  });
}
