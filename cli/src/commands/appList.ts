import type { AppListCommand } from "../commandTypes";
import { teamAppsPath } from "../appFramework";
import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord, writeLine } from "../output";
import { resolveTeamId } from "./resolveNames";
import { buildApiUrl, type CommandDeps } from "./shared";

export async function executeAppList(
  command: AppListCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const teamId = await resolveTeamId(
    command.team,
    command.serverUrl,
    command.token,
    deps,
  );

  // The server does the filtering (see appFramework.ts), so what is printed is
  // its response as it came. `--all-frameworks` asks for no filter.
  const response = await authenticatedRequest(deps, {
    init: {
      method: "GET",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      teamAppsPath(teamId, {
        allFrameworks: command.allFrameworks === true,
        ...(command.platform !== undefined ? { platform: command.platform } : {}),
      }),
    ),
  });

  // A server that predates the field ignores the filter and lists every app.
  if (
    command.platform !== undefined &&
    deps.stderr !== undefined &&
    isRecord(response) &&
    Array.isArray(response.apps) &&
    response.apps.some((app) => isRecord(app) && !("platform" in app))
  ) {
    writeLine(
      deps.stderr,
      "Warning: this server does not record an app's platform (server too old), so --platform was not applied and every app is listed.",
    );
  }

  return response;
}
