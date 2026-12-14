// `cmpatch team list` / `cmpatch team show`: the teams this principal can see,
// as `GET /v1/teams` and `GET /v1/teams/:teamId` report them. Teams are not
// created or disabled from the CLI; these only read. `cmpatch team access` is
// the caller's own roles and permissions on one team and on each app of it
// they hold a role on (`GET /v1/teams/:teamId/access`).

import type {
  TeamAccessCommand,
  TeamListCommand,
  TeamShowCommand,
} from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord } from "../output";
import type { ObjectField } from "../resultView";
import { readPath } from "../resultView";
import { resolveTeamId } from "./resolveNames";
import {
  buildApiUrl,
  type CommandDeps,
  withRequiredServerRoute,
} from "./shared";

export const TEAM_ACCESS_UNSUPPORTED_MESSAGE =
  "This server does not report your team access (server too old). Upgrade the server to use `cmpatch team access`.";

export async function executeTeamList(
  command: TeamListCommand,
  deps: CommandDeps,
): Promise<unknown> {
  // The server filters to the caller's teams, so what is printed is its
  // response as it came.
  return authenticatedRequest(deps, {
    init: {
      method: "GET",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(command.serverUrl, "/v1/teams"),
  });
}

export async function executeTeamShow(
  command: TeamShowCommand,
  deps: CommandDeps,
): Promise<unknown> {
  // The same resolution every team-scoped command uses: an id is taken as is,
  // a name is looked up, and no selector means the sole visible team or a
  // choice among several.
  const teamId = await resolveTeamId(
    command.team,
    command.serverUrl,
    command.token,
    deps,
  );

  return authenticatedRequest(deps, {
    init: {
      method: "GET",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(command.serverUrl, `/v1/teams/${encodeURIComponent(teamId)}`),
  });
}

export async function executeTeamAccess(
  command: TeamAccessCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const teamId = await resolveTeamId(
    command.team,
    command.serverUrl,
    command.token,
    deps,
  );

  // The server decides what the caller may do; this prints its answer.
  return withRequiredServerRoute(
    authenticatedRequest(deps, {
      init: {
        method: "GET",
      },
      serverUrl: command.serverUrl,
      token: command.token,
      url: buildApiUrl(
        command.serverUrl,
        `/v1/teams/${encodeURIComponent(teamId)}/access`,
      ),
    }),
    TEAM_ACCESS_UNSUPPORTED_MESSAGE,
    command.serverUrl,
  );
}

/**
 * Roles by key, as `--role` takes them, and permissions as the server names
 * them. An empty list is `-`; a list the server did not send leaves its row out.
 */
export const TEAM_ACCESS_FIELDS: readonly ObjectField[] = [
  ["Team ID", "access.team_id"],
  {
    cell: (record) =>
      joinList(readPath(record, "access.roles"), (role) =>
        isRecord(role) && typeof role.key === "string" ? role.key : undefined,
      ),
    label: "Roles",
    reads: ["access.roles"],
  },
  {
    cell: (record) =>
      joinList(readPath(record, "access.permissions"), (permission) =>
        typeof permission === "string" ? permission : undefined,
      ),
    label: "Permissions",
    reads: ["access.permissions"],
  },
  {
    // One line per app the caller holds a role on: `name: role (permissions)`.
    // An older server sends no `apps`, which leaves the row out.
    cell: (record) =>
      joinList(readPath(record, "access.apps"), (app) => {
        if (!isRecord(app)) {
          return undefined;
        }

        const name =
          typeof app.app_name === "string"
            ? app.app_name
            : typeof app.app_id === "string"
              ? app.app_id
              : undefined;
        if (name === undefined) {
          return undefined;
        }

        const roles = joinList(app.roles, (role) =>
          isRecord(role) && typeof role.key === "string" ? role.key : undefined,
        );
        const permissions = joinList(app.permissions, (permission) =>
          typeof permission === "string" ? permission : undefined,
        );

        return `${name}: ${roles ?? "-"} (${permissions ?? "-"})`;
      }),
    label: "App roles",
    reads: ["access.apps"],
  },
];

function joinList(
  value: unknown,
  label: (item: unknown) => string | undefined,
): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const labels = value
    .map(label)
    .filter((item): item is string => item !== undefined);

  return labels.length === 0 ? "-" : labels.join(", ");
}
