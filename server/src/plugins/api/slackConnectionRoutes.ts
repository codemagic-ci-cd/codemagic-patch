import type { FastifyInstance, FastifyRequest } from "fastify";

import { createProblem, sendProblem, type ProblemDetails } from "../../app/problemDetails";
import {
  authorizeVisibleResourceAccess,
  createTeamNotFoundProblem,
  requireControlPlanePrincipal,
  writeAuditEventIfConfigured,
} from "./routeSupport";
import type { ApiRoutesOptions } from "./routeTypes";
import {
  createSlackAppInUseProblem,
  createSlackNotConnectedProblem,
  parseSlackConnectionPutInput,
  toSlackConnectionWire,
} from "./slackConnectionSupport";

interface TeamParams {
  teamId: string;
}

/**
 * A team's Slack app for `/patch` (`server-tech-spec.md` → Slack `/patch`
 * command). Every route needs `slack.manage` on the team.
 *
 * PUT stays session-only: it stores the secret that decides which requests
 * are answered with the team's releases. Delete only stops answering, so it
 * takes an API token too.
 */
export function registerSlackConnectionRoutes(
  controlPlane: FastifyInstance,
  options: ApiRoutesOptions,
): void {
  controlPlane.put<{ Body: unknown; Params: TeamParams }>(
    "/teams/:teamId/slack",
    async (request, reply) => {
      const handlers = options.slackConnectionHandlers;
      if (!handlers) {
        return sendProblem(reply, notImplementedProblem());
      }

      const input = parseSlackConnectionPutInput(request.body);
      if (input.kind === "error") {
        return sendProblem(reply, input.problem);
      }

      const denied = await authorizeTeam(options, request, request.params.teamId);
      if (denied) {
        return sendProblem(reply, denied);
      }

      const result = await handlers.upsert({
        ...input.value,
        createdBy: requireControlPlanePrincipal(request).userId,
        teamId: request.params.teamId,
      });
      if (result.outcome === "slack_app_in_use") {
        return sendProblem(reply, createSlackAppInUseProblem());
      }
      if (result.outcome === "not_found") {
        return sendProblem(reply, createTeamNotFoundProblem(result));
      }

      const connection = toSlackConnectionWire(result.connection);
      await writeAuditEventIfConfigured(options.auditEventWriteHandler, request, {
        action: result.outcome === "created" ? "slack.connected" : "slack.updated",
        afterState: connection,
        beforeState:
          result.outcome === "updated" ? toSlackConnectionWire(result.previous) : null,
        resourceId: result.connection.id,
        resourceType: "slack_connection",
        result: "success",
        teamId: result.connection.teamId,
      });

      return { slack: connection };
    },
  );

  controlPlane.get<{ Params: TeamParams }>(
    "/teams/:teamId/slack",
    async (request, reply) => {
      const handlers = options.slackConnectionHandlers;
      if (!handlers) {
        return sendProblem(reply, notImplementedProblem());
      }

      const denied = await authorizeTeam(options, request, request.params.teamId);
      if (denied) {
        return sendProblem(reply, denied);
      }

      const connection = await handlers.get(request.params.teamId);
      return { slack: connection ? toSlackConnectionWire(connection) : null };
    },
  );

  controlPlane.delete<{ Params: TeamParams }>(
    "/teams/:teamId/slack",
    { config: { allowApiToken: true } },
    async (request, reply) => {
      const handlers = options.slackConnectionHandlers;
      if (!handlers) {
        return sendProblem(reply, notImplementedProblem());
      }

      const denied = await authorizeTeam(options, request, request.params.teamId);
      if (denied) {
        return sendProblem(reply, denied);
      }

      const deleted = await handlers.delete(request.params.teamId);
      if (!deleted) {
        return sendProblem(reply, createSlackNotConnectedProblem());
      }

      await writeAuditEventIfConfigured(options.auditEventWriteHandler, request, {
        action: "slack.disconnected",
        afterState: null,
        beforeState: toSlackConnectionWire(deleted),
        resourceId: deleted.id,
        resourceType: "slack_connection",
        result: "success",
        teamId: deleted.teamId,
      });

      reply.status(204);
      return reply.send();
    },
  );
}

function notImplementedProblem(): ProblemDetails {
  return createProblem({ detail: "Slack connections are not implemented", status: 501 });
}

/** Returns the problem to send, or `null` when the caller may manage the team's Slack app. */
async function authorizeTeam(
  options: ApiRoutesOptions,
  request: FastifyRequest,
  teamId: string,
) {
  const authorization = await authorizeVisibleResourceAccess(
    options.authorizationService,
    request.controlPlanePrincipal,
    "slack.manage",
    () => options.authorizationService!.resolveTeamScope(teamId),
    createTeamNotFoundProblem({ outcome: "not_found", reason: "team_not_found" }),
  );

  return authorization.kind === "error" ? authorization.problem : null;
}
