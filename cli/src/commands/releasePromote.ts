import type { ReleasePromoteCommand } from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { enforceMutationSafety } from "./mutationSafety";
import { assertExplicitBinaryVersion } from "../targetBinaryVersion";
import { resolveDeploymentId, resolveReleaseId } from "./resolveNames";
import { buildApiUrl, type CommandDeps } from "./shared";

export async function executeReleasePromote(
  command: ReleasePromoteCommand,
  deps: CommandDeps,
): Promise<unknown> {
  if (command.targetBinaryVersion !== undefined) {
    assertExplicitBinaryVersion(command.targetBinaryVersion);
  }

  const resolveOptions = {
    nonInteractive: command.nonInteractive === true || command.yes === true,
  };
  const sourceReleaseId = await resolveReleaseId(
    command.sourceRelease,
    command.serverUrl,
    command.token,
    deps,
    resolveOptions,
  );
  const destinationDeploymentId = await resolveDeploymentId(
    command.destinationDeployment,
    command.serverUrl,
    command.token,
    deps,
    resolveOptions,
  );
  const body: Record<string, boolean | number | string | null> = {
    destination_deployment_id: destinationDeploymentId,
    disabled: command.disabled,
  };

  if (command.isMandatory !== undefined) {
    body.is_mandatory = command.isMandatory;
  }

  body.no_duplicate_release_error = command.noDuplicateReleaseError;

  if (command.releaseNotes !== undefined) {
    body.release_notes = command.releaseNotes;
  }

  if (command.rolloutPercentage !== undefined) body.rollout_percentage = command.rolloutPercentage;

  if (command.targetBinaryVersion !== undefined) {
    body.target_binary_version = command.targetBinaryVersion;
  }

  await enforceMutationSafety(deps, {
    commandName: "release promote",
    fields: [
      ["serverUrl", command.serverUrl],
      ["sourceReleaseId", sourceReleaseId],
      ["sourceReleaseLabel", command.sourceRelease.releaseLabel],
      ["destinationDeploymentId", destinationDeploymentId],
      ["targetBinaryVersion", command.targetBinaryVersion],
      ["rollout", String(command.rolloutPercentage ?? "deployment default")],
      ["mandatory", command.isMandatory === undefined ? undefined : String(command.isMandatory)],
      ["disabled", String(command.disabled)],
      // Only a clear is worth a line: it replaces the inherited notes with none.
      ...(command.releaseNotes === null
        ? [["releaseNotes", "(cleared)"] as [string, string]]
        : []),
    ],
    nonInteractive: command.nonInteractive === true,
    yes: command.yes === true,
  });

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
      `/v1/releases/${encodeURIComponent(sourceReleaseId)}/promote`,
    ),
  });
}
