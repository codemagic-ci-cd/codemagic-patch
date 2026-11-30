// `cmpatch role list`: the role catalogue, as `GET /v1/iam/roles` returns it —
// each role's key, name and permissions. The same route resolves `--role` on
// the member commands; this prints it.

import { authenticatedRequest } from "../authenticatedRequest";
import type { RoleListCommand } from "../commandTypes";
import {
  buildApiUrl,
  type CommandDeps,
  withRequiredServerRoute,
  withUnavailableFeatureMessage,
} from "./shared";

export const ROLE_LIST_UNSUPPORTED_MESSAGE =
  "This server does not list roles (server too old). Upgrade the server to use `cmpatch role list`.";

export async function executeRoleList(
  command: RoleListCommand,
  deps: CommandDeps,
): Promise<unknown> {
  return withRequiredServerRoute(
    withUnavailableFeatureMessage(
      authenticatedRequest(deps, {
        init: { method: "GET" },
        serverUrl: command.serverUrl,
        token: command.token,
        url: buildApiUrl(command.serverUrl, "/v1/iam/roles"),
      }),
      "This server does not list roles (IAM role listing is not enabled).",
    ),
    ROLE_LIST_UNSUPPORTED_MESSAGE,
    command.serverUrl,
  );
}
