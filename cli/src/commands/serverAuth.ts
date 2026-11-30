// `cmpatch server auth`: how a server signs people in, from the public
// `GET /v1/auth/oauth/web-config` the dashboard's sign-in page reads — the
// enabled providers, the mode (`local-dev` on the local evaluation stack) and
// the server's own `warnings` about it. No credential is sent: the route is
// public, and it answers before anyone has signed in.
//
// A server without web OAuth answers 404 with an `about:blank` problem record.
// That is the route's answer ("web sign-in is not configured"), not a missing
// route, and is reported as the problem it is.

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
