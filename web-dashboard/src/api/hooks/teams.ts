// TanStack Query bindings for the teams endpoints.
// Conventions established by this shared hooks group (deployment hooks mirror them):
//   - an exported per-domain query-key factory rooted at a single `all` key;
//   - queryFn unwraps the wire envelope so the cache stores model entities
//     (pages never see `{ teams }`-style envelopes — the layering rule);
//   - errors propagate as HttpProblemError (UI classification happens later).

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

/** Query keys for the teams domain. */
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

/**
 * Whether the caller can see more than one team. Drives single-team UI gating
 * (OSS ships a fixed `default-team`): multi-team-only affordances — the
 * Transfer-app action, the team-name breadcrumb/subtitle — stay hidden until we
 * positively know there is somewhere else to go. Returns false while the list is
 * loading or errored, the safe default for a single-team install.
 */
export function useIsMultiTeam(): boolean {
  const { data } = useTeams();
  return (data?.length ?? 0) > 1;
}

/** `GET /v1/teams/:teamId` — `not-found`/`forbidden` when not visible. */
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

/**
 * `GET /v1/teams/:teamId/access` — the caller's own roles and effective
 * permissions on the team. The server computes them; the dashboard only reads
 * `permissions` (see rbac/useTeamRole).
 *
 * A refusal is data, not an error: it replaces the access cached from an
 * earlier read, so a later failed refetch (which keeps the last data) cannot
 * bring revoked permissions back. Other failures stay errors. Not sent
 * without a team id.
 */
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
