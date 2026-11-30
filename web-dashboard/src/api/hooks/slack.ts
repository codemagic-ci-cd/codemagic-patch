// TanStack Query binding for the team's Slack `/patch` connection. The
// dashboard only reads it; `cmpatch slack connect` creates and replaces it.
// The route needs `slack.manage`, so callers gate the query on it.

import { useQuery } from "@tanstack/react-query";

import { authenticatedRequest } from "../client";

export interface SlackConnectionWire {
  created_at: string;
  id: string;
  slack_app_id: string;
  slack_team_id: string | null;
  team_id: string;
  updated_at: string;
}

export interface SlackConnection {
  createdAt: string;
  id: string;
  slackAppId: string;
  slackTeamId: string | null;
  teamId: string;
  updatedAt: string;
}

export function fromSlackConnectionWire(wire: SlackConnectionWire): SlackConnection {
  return {
    createdAt: wire.created_at,
    id: wire.id,
    slackAppId: wire.slack_app_id,
    slackTeamId: wire.slack_team_id,
    teamId: wire.team_id,
    updatedAt: wire.updated_at,
  };
}

export const slackKeys = {
  all: ["slack"] as const,
  connection: (teamId: string) => [...slackKeys.all, "connection", teamId] as const,
};

/** `GET /v1/teams/:teamId/slack`; `null` when the team has no Slack app connected. */
export function useSlackConnection(teamId: string, options: { enabled: boolean }) {
  return useQuery({
    enabled: options.enabled,
    queryKey: slackKeys.connection(teamId),
    queryFn: async ({ signal }) => {
      const { slack } = await authenticatedRequest<{ slack: SlackConnectionWire | null }>({
        method: "GET",
        path: `/teams/${encodeURIComponent(teamId)}/slack`,
        signal,
      });
      return slack === null ? null : fromSlackConnectionWire(slack);
    },
  });
}
