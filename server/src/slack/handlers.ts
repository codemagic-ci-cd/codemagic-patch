import type { SlackConnection, SlackConnectionId, TeamId, UserId } from "../domain";
import type {
  SlackCommandConnection,
  SlackConnectionRepository,
  UpsertSlackConnectionResult,
} from "../repositories";

/**
 * What the Slack routes call: the `/v1/teams/:teamId/slack` management routes
 * and the public `/slack/commands/patch` lookup. Authorization and input
 * shape are the routes' job.
 */
export interface SlackConnectionHandlers {
  delete(teamId: string): Promise<SlackConnection | null>;
  findBySlackAppId(slackAppId: string): Promise<SlackCommandConnection | null>;
  get(teamId: string): Promise<SlackConnection | null>;
  upsert(input: {
    createdBy: string;
    signingSecret: string;
    slackAppId: string;
    /** `undefined` when the request left the field out. */
    slackTeamId: string | null | undefined;
    teamId: string;
  }): Promise<UpsertSlackConnectionResult>;
}

export function createSlackConnectionHandlers(dependencies: {
  createConnectionId: () => string;
  now?: () => Date;
  repository: SlackConnectionRepository;
}): SlackConnectionHandlers {
  const { repository } = dependencies;
  const now = dependencies.now ?? (() => new Date());

  return {
    delete: (teamId) => repository.deleteConnection(teamId as TeamId),
    findBySlackAppId: (slackAppId) => repository.findActiveConnectionBySlackAppId(slackAppId),
    get: (teamId) => repository.getConnection(teamId as TeamId),
    upsert: (input) =>
      repository.upsertConnection({
        createdBy: input.createdBy as UserId,
        id: dependencies.createConnectionId() as SlackConnectionId,
        now: now(),
        signingSecret: input.signingSecret,
        slackAppId: input.slackAppId,
        slackTeamId: input.slackTeamId,
        teamId: input.teamId as TeamId,
      }),
  };
}
