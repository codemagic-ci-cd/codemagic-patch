import type { AppCreateCommand } from "../commandTypes";
import { APP_FRAMEWORK } from "../appFramework";
import { appPlatformCommand } from "../appPlatform";
import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord, writeLine } from "../output";
import { resolveTeamId } from "./resolveNames";
import { buildApiUrl, type CommandDeps } from "./shared";

export async function executeAppCreate(
  command: AppCreateCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const teamId =
    command.team.teamId ??
    (await resolveTeamId(command.team, command.serverUrl, command.token, deps));

  const response = await authenticatedRequest(deps, {
    init: {
      body: JSON.stringify({
        // Always sent, never asked for: there is no --framework flag and no
        // question, because every app this CLI creates is a React Native app.
        // What the server does with the value is in appFramework.ts.
        framework: APP_FRAMEWORK,
        name: command.name,
        ...(command.platform !== undefined ? { platform: command.platform } : {}),
        require_code_signing: command.requireCodeSigning,
        team_id: teamId,
      }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": deps.randomUUID(),
      },
      method: "POST",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(command.serverUrl, "/v1/apps"),
  });

  // A server that predates the field ignores it and answers without one.
  const app = isRecord(response) ? response.app : undefined;
  if (
    command.platform !== undefined &&
    isRecord(app) &&
    !("platform" in app) &&
    deps.stderr !== undefined
  ) {
    writeLine(
      deps.stderr,
      `Warning: this server does not record an app's platform yet (server too old), so app ${command.name} was created without one. After upgrading the server, run \`${appPlatformCommand({ id: typeof app.id === "string" ? app.id : "<id>" }, command.platform)}\`.`,
    );
  }

  return response;
}
