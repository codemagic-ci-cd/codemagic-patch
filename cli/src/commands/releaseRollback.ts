import type { ReleaseRollbackCommand } from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { enforceMutationSafety } from "./mutationSafety";
import { resolveDeploymentId } from "./resolveNames";
import {
  buildApiUrl,
  buildApiUrlWithQuery,
  withRequiredServerRoute,
  type CommandDeps,
} from "./shared";

export async function executeReleaseRollback(
  command: ReleaseRollbackCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const deploymentId = await resolveDeploymentId(
    command.deployment,
    command.serverUrl,
    command.token,
    deps,
    {
      nonInteractive:
        command.dryRun === true || command.nonInteractive === true || command.yes === true,
    },
  );
  await enforceMutationSafety(deps, {
    commandName: "release rollback",
    dryRun: command.dryRun,
    fields: [
      ["serverUrl", command.serverUrl],
      ["deploymentId", deploymentId],
      ["targetReleaseLabel", command.targetReleaseLabel],
      ...(command.expectedTargetReleaseId
        ? [["expectedTargetReleaseId", command.expectedTargetReleaseId] as [string, string]]
        : []),
    ],
    nonInteractive: command.nonInteractive === true,
    yes: command.yes === true,
  });
  if (command.dryRun || command.expectedTargetReleaseId) {
    const url = buildApiUrlWithQuery(
      command.serverUrl,
      `/v1/deployments/${encodeURIComponent(deploymentId)}/rollback-preview`,
      {
        target_release_label: command.targetReleaseLabel,
        limit: command.limit,
        offset: command.offset,
      },
    );
    const preview = await withRequiredServerRoute(
      authenticatedRequest(deps, {
        url,
        init: { method: "GET" },
        serverUrl: command.serverUrl,
        token: command.token,
      }),
      "This server does not support rollback preview (server too old). Upgrade the server to use rollback preview or guarded execution.",
      command.serverUrl,
      true,
    );
    if (command.dryRun) return preview;
  }
  const body = {
    ...(command.targetReleaseLabel !== undefined && {
      target_release_label: command.targetReleaseLabel,
    }),
    ...(command.expectedTargetReleaseId && {
      expected_target_release_id: command.expectedTargetReleaseId,
    }),
  };

  return authenticatedRequest(deps, {
    init: {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        "idempotency-key": deps.randomUUID(),
      },
      method: "POST",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/deployments/${encodeURIComponent(deploymentId)}/rollback`,
    ),
  });
}
