// Single shared QueryClient, module-scope so React never
// recreates it. Defaults tuned for the dashboard:
// - retry: HttpProblemError 401/403/404/501 responses are deterministic — auth
//   recovery is the API client's refresh-once job, and RBAC, absence, and an
//   endpoint this server does not offer don't heal on retry — so they are NEVER
//   retried. Neither is a 503 `metrics_read_timeout`: the server already waited
//   up to 30s, and a retry would double that. Everything else gets at most one
//   retry before surfacing through ErrorState.
// - staleTime 30s: list/detail reads tolerate short staleness because every
//   mutation invalidates its keys explicitly (api/hooks convention), and the
//   time-critical reads that use refetchInterval (release-detail job poll;
//   deployment history while a newest row is still uploaded/processing)
//   ignore staleTime.
// - refetchOnWindowFocus off: refetching is explicit (mutations, polling,
//   user-driven Retry) so tab switches don't thrash the API.

import { QueryClient } from "@tanstack/react-query";

import { HttpProblemError } from "./api/problem";

const NEVER_RETRY_STATUSES = new Set([401, 403, 404, 501]);

export function shouldRetryQuery(failureCount: number, error: Error): boolean {
  if (
    error instanceof HttpProblemError &&
    (NEVER_RETRY_STATUSES.has(error.status) ||
      (error.status === 503 &&
        error.extensions.reason === "metrics_read_timeout"))
  ) {
    return false;
  }
  return failureCount < 1;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: shouldRetryQuery,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});
