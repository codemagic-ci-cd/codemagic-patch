// A 501 means this deployment has no status handler.

import { useQuery } from "@tanstack/react-query";

import { authenticatedRequest } from "../client";
import { HttpProblemError } from "../problem";
import { fromServerStatusWire, type ServerStatusWire } from "../wire";
import { serverStatusAvailability } from "../../model/serverStatus";

export const serverStatusKeys = {
  all: ["server-status"] as const,
  detail: () => [...serverStatusKeys.all, "detail"] as const,
};

export function isServerStatusUnavailable(error: unknown): boolean {
  return error instanceof HttpProblemError && error.status === 501;
}

export function useServerStatus(options: { staleTime?: number } = {}) {
  return useQuery({
    queryKey: serverStatusKeys.detail(),
    queryFn: async ({ signal }) => {
      const wire = await authenticatedRequest<ServerStatusWire>({
        method: "GET",
        path: "/server/status",
        signal,
      });
      return fromServerStatusWire(wire);
    },
    retry: (failureCount, error) =>
      !isServerStatusUnavailable(error) && failureCount < 1,
    staleTime: options.staleTime,
  });
}

const AVAILABILITY_STALE_TIME_MS = 5 * 60_000;

/** Sidebar gate: `unknown` until the first answer, `unavailable` on 501. */
export function useServerStatusAvailability() {
  const query = useServerStatus({ staleTime: AVAILABILITY_STALE_TIME_MS });
  return serverStatusAvailability({
    isPending: query.isPending,
    unavailable: query.isError && isServerStatusUnavailable(query.error),
  });
}
