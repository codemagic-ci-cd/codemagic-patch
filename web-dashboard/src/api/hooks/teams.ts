import { useQuery } from "@tanstack/react-query";

import type { TeamAccess } from "../../model/iam";
import { authenticatedRequest } from "../client";
import { HttpProblemError } from "../problem";
import {
  fromTeamAccessWire,
  fromTeamWire,
  type TeamAccessWireResponse,
  type TeamsListWireResponse,
  type TeamWireResponse,
} from "../wire";

export const teamKeys = {
  all: ["teams"] as const,
  list: () => [...teamKeys.all, "list"] as const,
  detail: (teamId: string) => [...teamKeys.all, "detail", teamId] as const,
  access: (teamId: string) => [...teamKeys.all, "access", teamId] as const,
};

/** `GET /v1/teams` (`team.read`) — visibility-filtered to the caller's teams. */
export function useTeams() {
  return useQuery({
    queryKey: teamKeys.list(),
    queryFn: async ({ signal }) => {
      const { teams } = await authenticatedRequest<TeamsListWireResponse>({
        method: "GET",
        path: "/teams",
        signal,
      });
      return teams.map(fromTeamWire);
    },
  });
}

/** Hide team-switching actions until a second team is known to exist. */
export function useIsMultiTeam(): boolean {
  const { data } = useTeams();
  return (data?.length ?? 0) > 1;
}

export function useTeam(teamId: string) {
  return useQuery({
    queryKey: teamKeys.detail(teamId),
    queryFn: async ({ signal }) => {
      const { team } = await authenticatedRequest<TeamWireResponse>({
        method: "GET",
        path: `/teams/${encodeURIComponent(teamId)}`,
        signal,
      });
      return fromTeamWire(team);
    },
  });
}

/**
 * What the access read answered: the caller's access, or the server's refusal
 * (403/404: the caller has no access to the team, for example after removing
 * their own binding).
 */
export type TeamAccessRead =
  | { kind: "granted"; access: TeamAccess }
  | { kind: "denied"; error: HttpProblemError };

/** Cache refusals so a failed refetch cannot restore revoked permissions. */
export function useTeamAccess(teamId: string) {
  return useQuery({
    enabled: teamId !== "",
    queryKey: teamKeys.access(teamId),
    queryFn: async ({ signal }): Promise<TeamAccessRead> => {
      try {
        const { access } = await authenticatedRequest<TeamAccessWireResponse>({
          method: "GET",
          path: `/teams/${encodeURIComponent(teamId)}/access`,
          signal,
        });
        return { kind: "granted", access: fromTeamAccessWire(access) };
      } catch (error) {
        if (deniesTeamAccess(error)) {
          return { kind: "denied", error };
        }
        throw error;
      }
    },
  });
}

/**
 * Whether a failed access read is the server saying the caller has no access
 * to the team now (403/404), as opposed to a read that did not get an answer.
 */
export function deniesTeamAccess(error: unknown): error is HttpProblemError {
  return (
    error instanceof HttpProblemError &&
    (error.status === 403 || error.status === 404)
  );
}
