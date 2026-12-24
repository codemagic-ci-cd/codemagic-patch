// Auth recovery belongs to the API client. Retrying a metrics timeout can double an already
// long wait.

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
