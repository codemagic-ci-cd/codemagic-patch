import { request } from "../http";
import type { ServerAuthCommand } from "../commandTypes";
import { HttpProblemError } from "../problem-details";
import { buildApiUrl, type CommandDeps, withRequiredServerRoute } from "./shared";

export const SERVER_AUTH_UNSUPPORTED_MESSAGE =
  "This server does not publish its sign-in configuration (server too old). Upgrade the server to use `cmpatch server auth`.";

export async function executeServerAuth(
  command: ServerAuthCommand,
  deps: CommandDeps,
): Promise<unknown> {
  try {
    return await withRequiredServerRoute(
      request(deps.fetch, buildApiUrl(command.serverUrl, "/v1/auth/oauth/web-config"), {
        method: "GET",
      }),
      SERVER_AUTH_UNSUPPORTED_MESSAGE,
      command.serverUrl,
    );
  } catch (error) {
    // `request` does not know which server it asked; the error report says.
    if (error instanceof HttpProblemError && error.serverUrl === undefined) {
      throw new HttpProblemError(error.problem, error.responseStatus, command.serverUrl);
    }
    throw error;
  }
}
