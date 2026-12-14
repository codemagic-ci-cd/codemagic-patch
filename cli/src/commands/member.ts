import type {
  MemberAddCommand,
  MemberAppSelector,
  MemberInviteCommand,
  MemberInviteListCommand,
  MemberInviteRevokeCommand,
  MemberListCommand,
  MemberProvisionCommand,
  MemberRemoveCommand,
  MemberRotateTokenCommand,
  MemberUpdateCommand,
  MemberUserSelector,
} from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord } from "../output";
import type { ActionSummary } from "../resultView";
import {
  buildApiUrl,
  buildApiUrlWithQuery,
  type CommandDeps,
  UsageError,
  withRequiredServerRoute,
} from "./shared";
import { assertMutationConfirmable, enforceMutationSafety } from "./mutationSafety";
import { resolveAppId, resolveTeamId } from "./resolveNames";

type Role = {
  id: string;
  key: string;
};

type RoleBinding = {
  /** The app of an app binding; null for a team-wide binding. */
  app: { id: string; name?: string } | null;
  id: string;
  role: {
    id?: string;
    key: string;
  };
  user: {
    email?: string;
    id: string;
    /** Set on a service account: the team that owns it. */
    ownerTeamId?: string;
  };
};

export async function executeMemberList(
  command: MemberListCommand,
  deps: CommandDeps,
): Promise<unknown> {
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
    url: buildApiUrlWithQuery(command.serverUrl, "/v1/iam/role-bindings", {
      team_id: teamId,
    }),
  });
}

export async function executeMemberAdd(
  command: MemberAddCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const teamId = await resolveTeamId(
    command.team,
    command.serverUrl,
    command.token,
    deps,
  );
  const appId = await resolveMemberAppId(command.app, teamId, command, deps);
  const roleId = await resolveRoleId(
    command.roleKey,
    command.serverUrl,
    command.token,
    deps,
  );

  return assertGrantedOnApp(await authenticatedRequest(deps, {
    init: {
      body: JSON.stringify({
        ...appIdRequestBody(appId),
        role_id: roleId,
        team_id: teamId,
        ...toUserSelectorRequestBody(command.user),
      }),
      headers: {
        "content-type": "application/json",
      },
      method: "POST",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(command.serverUrl, "/v1/iam/role-bindings"),
  }), appId);
}

export async function executeMemberInvite(
  command: MemberInviteCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const teamId = await resolveTeamId(
    command.team,
    command.serverUrl,
    command.token,
    deps,
  );
  const appId = await resolveMemberAppId(command.app, teamId, command, deps);
  const roleId = await resolveRoleId(
    command.roleKey,
    command.serverUrl,
    command.token,
    deps,
  );

  return assertGrantedOnApp(await authenticatedRequest(deps, {
    init: {
      body: JSON.stringify({
        ...appIdRequestBody(appId),
        ...(command.target.email !== undefined
          ? { email: command.target.email }
          : { github_handle: command.target.githubHandle }),
        ...(command.expiresInDays !== undefined
          ? { expires_in_days: command.expiresInDays }
          : {}),
        role_id: roleId,
        team_id: teamId,
      }),
      headers: {
        "content-type": "application/json",
      },
      method: "POST",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(command.serverUrl, "/v1/iam/invitations"),
  }), appId);
}

export async function executeMemberProvision(
  command: MemberProvisionCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const teamId = await resolveTeamId(
    command.team,
    command.serverUrl,
    command.token,
    deps,
  );
  const appId = await resolveMemberAppId(command.app, teamId, command, deps);
  const roleId = await resolveRoleId(
    command.roleKey,
    command.serverUrl,
    command.token,
    deps,
  );

  return assertGrantedOnApp(await authenticatedRequest(deps, {
    init: {
      body: JSON.stringify({
        ...appIdRequestBody(appId),
        email: command.email,
        ...(command.displayName !== undefined
          ? { display_name: command.displayName }
          : {}),
        ...(command.expiresInDays !== undefined
          ? { expires_in_days: command.expiresInDays }
          : {}),
        role_id: roleId,
        team_id: teamId,
        ...(command.tokenDisplayName !== undefined
          ? { token_display_name: command.tokenDisplayName }
          : {}),
      }),
      headers: {
        "content-type": "application/json",
      },
      method: "POST",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(command.serverUrl, "/v1/iam/users"),
  }), appId);
}

export async function executeMemberRotateToken(
  command: MemberRotateTokenCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const safety = {
    commandName: "member rotate-token",
    nonInteractive: command.nonInteractive === true,
    yes: command.yes === true,
  };
  // As in member remove: the note names the account the reads find.
  assertMutationConfirmable(deps, safety);

  const teamId = await resolveTeamId(
    command.team,
    command.serverUrl,
    command.token,
    deps,
  );
  const binding = (
    await listRoleBindings(teamId, command.serverUrl, command.token, deps)
  ).find((roleBinding) => sameEmail(roleBinding.user.email, command.email));

  if (binding === undefined) {
    throw new UsageError(
      `Email "${command.email}" is not a member of team "${teamId}".`,
    );
  }

  // The server answers this case with a plain 404; the list already says why.
  if (binding.user.ownerTeamId !== teamId) {
    throw new UsageError(
      `"${command.email}" is not a service account this team owns. A member who signs in creates their own tokens with \`cmpatch token create\`.`,
    );
  }

  await enforceMutationSafety(deps, {
    ...safety,
    fields: [
      ["serverUrl", command.serverUrl],
      ["teamId", teamId],
      ["userId", binding.user.id],
      ["email", binding.user.email],
      ["effect", "the account's current token stops working"],
    ],
  });

  return authenticatedRequest(deps, {
    init: {
      body: JSON.stringify({
        ...(command.expiresInDays !== undefined
          ? { expires_in_days: command.expiresInDays }
          : {}),
        team_id: teamId,
        ...(command.tokenDisplayName !== undefined
          ? { token_display_name: command.tokenDisplayName }
          : {}),
      }),
      headers: {
        "content-type": "application/json",
      },
      method: "POST",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/iam/users/${encodeURIComponent(binding.user.id)}/rotate-token`,
    ),
  });
}

export async function executeMemberInviteList(
  command: MemberInviteListCommand,
  deps: CommandDeps,
): Promise<unknown> {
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
    url: buildApiUrlWithQuery(command.serverUrl, "/v1/iam/invitations", {
      ...(command.status !== undefined ? { status: command.status } : {}),
      team_id: teamId,
    }),
  });
}

export async function executeMemberInviteRevoke(
  command: MemberInviteRevokeCommand,
  deps: CommandDeps,
): Promise<unknown> {
  // The invitation id is all the command has: the email and team would take a
  // team-scoped list read, so the note names the id the user passed.
  await enforceMutationSafety(deps, {
    commandName: "member invite-revoke",
    fields: [
      ["serverUrl", command.serverUrl],
      ["invitationId", command.invitationId],
    ],
    nonInteractive: command.nonInteractive === true,
    yes: command.yes === true,
  });

  return authenticatedRequest(deps, {
    init: {
      method: "DELETE",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/iam/invitations/${encodeURIComponent(command.invitationId)}`,
    ),
  });
}

export async function executeMemberRemove(
  command: MemberRemoveCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const safety = {
    commandName: "member remove",
    nonInteractive: command.nonInteractive === true,
    yes: command.yes === true,
  };
  // The note names the member the reads find, so the confirm comes after
  // them; a run that could not answer it is refused before the first read.
  assertMutationConfirmable(deps, safety);

  let bindingId: string;
  let fields: Array<[string, string | undefined]>;

  if (command.bindingId !== undefined) {
    bindingId = command.bindingId;
    fields = [
      ["serverUrl", command.serverUrl],
      ["bindingId", bindingId],
    ];
  } else {
    const { binding, teamId } = await resolveRoleBinding(
      command.team,
      command.user,
      command.roleKey,
      command.app,
      command.serverUrl,
      command.token,
      deps,
    );
    bindingId = binding.id;
    fields = [
      ["serverUrl", command.serverUrl],
      ["teamId", teamId],
      ["userId", binding.user.id],
      ["email", binding.user.email],
      ["role", binding.role.key],
      ["scope", describeBindingScope(binding)],
    ];
  }

  await enforceMutationSafety(deps, { ...safety, fields });

  return authenticatedRequest(deps, {
    init: {
      method: "DELETE",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/iam/role-bindings/${encodeURIComponent(bindingId)}`,
    ),
  });
}

async function resolveRoleId(
  roleKey: string,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
): Promise<string> {
  const response = await authenticatedRequest(deps, {
    init: {
      method: "GET",
    },
    serverUrl,
    token,
    url: buildApiUrl(serverUrl, "/v1/iam/roles"),
  });
  const roles = parseRoleListResponse(response);
  const matchingRole = roles.find((role) => role.key === roleKey);

  if (!matchingRole) {
    const availableRoles = roles.map((role) => role.key).join(", ");
    throw new UsageError(
      `Role "${roleKey}" not found${availableRoles.length > 0 ? `. Available roles: ${availableRoles}` : ""}.`,
    );
  }

  return matchingRole.id;
}

export async function executeMemberUpdate(
  command: MemberUpdateCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const safety = {
    commandName: "member update",
    nonInteractive: command.nonInteractive === true,
    yes: command.yes === true,
  };
  // As in member remove: the confirm follows the reads that name the member
  // and check the new role, and a run that could not answer it reads nothing.
  assertMutationConfirmable(deps, safety);

  let bindingId: string;
  let fields: Array<[string, string | undefined]>;

  if (command.bindingId !== undefined) {
    bindingId = command.bindingId;
    fields = [
      ["serverUrl", command.serverUrl],
      ["bindingId", bindingId],
      ["role", command.roleKey],
    ];
  } else {
    const { binding, teamId } = await resolveRoleBinding(
      command.team,
      command.user,
      command.fromRoleKey,
      command.app,
      command.serverUrl,
      command.token,
      deps,
    );
    bindingId = binding.id;
    fields = [
      ["serverUrl", command.serverUrl],
      ["teamId", teamId],
      ["userId", binding.user.id],
      ["email", binding.user.email],
      ["scope", describeBindingScope(binding)],
      ["fromRole", binding.role.key],
      ["role", command.roleKey],
    ];
  }

  const roleId = await resolveRoleId(
    command.roleKey,
    command.serverUrl,
    command.token,
    deps,
  );

  await enforceMutationSafety(deps, { ...safety, fields });

  return authenticatedRequest(deps, {
    init: {
      body: JSON.stringify({ role_id: roleId }),
      headers: {
        "content-type": "application/json",
      },
      method: "PATCH",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/iam/role-bindings/${encodeURIComponent(bindingId)}`,
    ),
  });
}

// `roleKey` narrows to a single binding when the member holds several roles.
// It is optional for `member update`, where the caller may omit --from-role.
// `app` narrows to the member's binding on that app; without it a team-wide
// binding and an app binding with the same role are ambiguous.
async function resolveRoleBinding(
  team: MemberListCommand["team"],
  user: MemberUserSelector,
  roleKey: string | undefined,
  app: MemberAppSelector | undefined,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
): Promise<{ binding: RoleBinding; teamId: string }> {
  const teamId = await resolveTeamId(team, serverUrl, token, deps);
  const roleBindings = await listRoleBindings(teamId, serverUrl, token, deps);
  const matches = roleBindings.filter(
    (roleBinding) =>
      (roleKey === undefined || roleBinding.role.key === roleKey) &&
      (app === undefined || appSelectorMatches(roleBinding, app)) &&
      userSelectorMatches(roleBinding, user),
  );

  if (matches.length === 1) {
    return { binding: matches[0], teamId };
  }

  const userDescription =
    user.userId !== undefined ? `user "${user.userId}"` : `email "${user.email}"`;
  const roleDescription =
    (roleKey !== undefined ? ` with role "${roleKey}"` : "") +
    (app === undefined
      ? ""
      : app.appId !== undefined
        ? ` on app "${app.appId}"`
        : ` on app "${app.appName}"`);

  if (matches.length === 0) {
    throw new UsageError(
      `Role binding for ${userDescription}${roleDescription} was not found in team "${teamId}".`,
    );
  }

  const matchingIds = matches
    .map((match) => `${match.id} (${match.role.key}, ${describeBindingScope(match)})`)
    .join(", ");

  if (roleKey === undefined) {
    throw new UsageError(
      `Member ${userDescription} holds multiple roles in team "${teamId}". Pass --from-role, --app, or --binding-id to choose one. Matching bindings: ${matchingIds}`,
    );
  }

  throw new UsageError(
    `Role binding for ${userDescription}${roleDescription} is ambiguous. Pass --app or --binding-id to choose one. Matching bindings: ${matchingIds}`,
  );
}

/** `team` for a team-wide binding, `app <name>` for an app binding. */
function describeBindingScope(binding: RoleBinding): string {
  return binding.app === null
    ? "team"
    : `app ${binding.app.name ?? binding.app.id}`;
}

function appSelectorMatches(
  roleBinding: RoleBinding,
  app: MemberAppSelector,
): boolean {
  if (roleBinding.app === null) {
    return false;
  }

  return app.appId !== undefined
    ? roleBinding.app.id === app.appId
    : roleBinding.app.name === app.appName;
}

export const APP_SCOPE_UNSUPPORTED_MESSAGE =
  "This server does not support roles on one app (server too old), so --app would grant the role on the whole team. Upgrade the server to use --app or --app-id.";

/**
 * The app id a role is granted on; null grants it team-wide. A server older
 * than app-scoped roles ignores `app_id` and grants team-wide, which for
 * `member provision` would mint a token for every app, so the CLI asks first:
 * only a server that reports `apps` in the caller's team access knows app
 * scope. Nothing is granted when it does not.
 */
async function resolveMemberAppId(
  app: MemberAppSelector | undefined,
  teamId: string,
  command: { serverUrl: string; token?: string },
  deps: CommandDeps,
): Promise<string | null> {
  if (app === undefined) {
    return null;
  }

  const access = await withRequiredServerRoute(
    authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl: command.serverUrl,
      token: command.token,
      url: buildApiUrl(
        command.serverUrl,
        `/v1/teams/${encodeURIComponent(teamId)}/access`,
      ),
    }),
    APP_SCOPE_UNSUPPORTED_MESSAGE,
    command.serverUrl,
  );
  if (!isRecord(access) || !isRecord(access.access) || !Array.isArray(access.access.apps)) {
    throw new UsageError(APP_SCOPE_UNSUPPORTED_MESSAGE);
  }

  return app.appId !== undefined
    ? app.appId
    : resolveAppId(
        { appName: app.appName, teamId },
        command.serverUrl,
        command.token,
        deps,
      );
}

/**
 * After a grant with `--app`: the binding or invitation the server answered
 * with must be on that app. The access check above makes a team-wide answer
 * unexpected; if one comes anyway, say so instead of reporting success.
 */
function assertGrantedOnApp(result: unknown, appId: string | null): unknown {
  if (appId === null || !isRecord(result)) {
    return result;
  }

  const granted = isRecord(result.role_binding)
    ? result.role_binding
    : isRecord(result.invitation)
      ? result.invitation
      : undefined;
  const grantedAppId =
    granted !== undefined && isRecord(granted.app) ? granted.app.id : undefined;

  if (granted !== undefined && grantedAppId !== appId) {
    const id = typeof granted.id === "string" ? granted.id : "unknown";
    throw new UsageError(
      `The server did not limit the grant to app "${appId}" (${isRecord(result.role_binding) ? `role binding ${id}` : `invitation ${id}`}). Review it with \`cmpatch member list\` and remove it if it is team-wide.`,
    );
  }

  return result;
}

function appIdRequestBody(appId: string | null): { app_id?: string } {
  return appId === null ? {} : { app_id: appId };
}

async function listRoleBindings(
  teamId: string,
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
): Promise<RoleBinding[]> {
  const response = await authenticatedRequest(deps, {
    init: {
      method: "GET",
    },
    serverUrl,
    token,
    url: buildApiUrlWithQuery(serverUrl, "/v1/iam/role-bindings", {
      team_id: teamId,
    }),
  });

  return parseRoleBindingListResponse(response);
}

function userSelectorMatches(
  roleBinding: RoleBinding,
  user: MemberUserSelector,
): boolean {
  if (user.userId !== undefined) {
    return roleBinding.user.id === user.userId;
  }

  return sameEmail(roleBinding.user.email, user.email);
}

/** The server stores emails trimmed and lowercased; compare the way it does. */
function sameEmail(stored: string | undefined, given: string): boolean {
  return stored === given.trim().toLowerCase();
}

function toUserSelectorRequestBody(
  user: MemberUserSelector,
): { email: string } | { user_id: string } {
  return user.userId !== undefined
    ? { user_id: user.userId }
    : { email: user.email };
}

function parseRoleListResponse(response: unknown): Role[] {
  if (!isRecord(response) || !Array.isArray(response.roles)) {
    throw new UsageError(
      'Malformed IAM roles response: expected { "roles": [{ "id": string, "key": string }] }',
    );
  }

  return response.roles.map((role, index) => {
    if (
      !isRecord(role) ||
      typeof role.id !== "string" ||
      role.id.length === 0 ||
      typeof role.key !== "string" ||
      role.key.length === 0
    ) {
      throw new UsageError(
        `Malformed IAM roles response: item ${index} must include string id and key`,
      );
    }

    return {
      id: role.id,
      key: role.key,
    };
  });
}

function parseRoleBindingListResponse(response: unknown): RoleBinding[] {
  if (!isRecord(response) || !Array.isArray(response.role_bindings)) {
    throw new UsageError(
      'Malformed IAM role bindings response: expected { "role_bindings": [...] }',
    );
  }

  return response.role_bindings.map((roleBinding, index) => {
    if (
      !isRecord(roleBinding) ||
      typeof roleBinding.id !== "string" ||
      roleBinding.id.length === 0 ||
      !isRecord(roleBinding.user) ||
      typeof roleBinding.user.id !== "string" ||
      roleBinding.user.id.length === 0 ||
      !isRecord(roleBinding.role) ||
      typeof roleBinding.role.key !== "string" ||
      roleBinding.role.key.length === 0
    ) {
      throw new UsageError(
        `Malformed IAM role bindings response: item ${index} must include binding id, user id, and role key`,
      );
    }

    if (
      roleBinding.user.email !== undefined &&
      typeof roleBinding.user.email !== "string"
    ) {
      throw new UsageError(
        `Malformed IAM role bindings response: item ${index} user email must be a string when provided`,
      );
    }

    return {
      app: parseBindingApp(roleBinding.app),
      id: roleBinding.id,
      role: {
        ...(typeof roleBinding.role.id === "string"
          ? { id: roleBinding.role.id }
          : {}),
        key: roleBinding.role.key,
      },
      user: {
        ...(roleBinding.user.email !== undefined
          ? { email: roleBinding.user.email }
          : {}),
        id: roleBinding.user.id,
        ...(typeof roleBinding.user.owner_team_id === "string"
          ? { ownerTeamId: roleBinding.user.owner_team_id }
          : {}),
      },
    };
  });
}

/** An older server sends no `app`: every binding it lists is team-wide. */
function parseBindingApp(value: unknown): RoleBinding["app"] {
  if (!isRecord(value) || typeof value.id !== "string") {
    return null;
  }

  return {
    id: value.id,
    ...(typeof value.name === "string" ? { name: value.name } : {}),
  };
}

/**
 * `member add` in text: what the server says the call did. `created` is the
 * server's answer; without it (an older server) the sentence states the
 * member's role and claims neither "added" nor "already there".
 */
export function summarizeMemberAdd(result: unknown): ActionSummary | null {
  const binding = readBindingSummary(isRecord(result) ? result.role_binding : undefined);
  if (binding === null || !isRecord(result)) {
    return null;
  }

  if (result.created === true) {
    return {
      hint: "Run `cmpatch member list` to see the team.",
      summary: `Added ${binding.member} as ${binding.role}${binding.where}`,
    };
  }

  if (result.created === false) {
    return { summary: `${binding.member} already has the ${binding.role} role${binding.where}; nothing changed` };
  }

  return { summary: `${binding.member} has the ${binding.role} role${binding.where}` };
}

/**
 * `member invite` in text, by the server's `outcome` and `created`: a new or
 * existing pending invitation, a role granted to an existing account at once,
 * or a role the account already held.
 */
export function summarizeMemberInvite(result: unknown): ActionSummary | null {
  if (!isRecord(result) || typeof result.outcome !== "string") {
    return null;
  }

  const created = typeof result.created === "boolean" ? result.created : undefined;

  if (result.outcome === "pending") {
    const invitation = isRecord(result.invitation) ? result.invitation : undefined;
    const target =
      typeof invitation?.email === "string"
        ? invitation.email
        : typeof invitation?.github_handle === "string"
          ? `@${invitation.github_handle}`
          : undefined;
    const role = isRecord(invitation?.role) ? invitation.role.key : undefined;
    if (target === undefined || typeof role !== "string") {
      return null;
    }

    const where = describeSummaryApp(invitation?.app);

    const hint = "Access starts at their next sign-in. Run `cmpatch member invite-list` to see pending invitations.";
    if (created === true) {
      return { hint, summary: `Invited ${target} as ${role}${where}` };
    }

    if (created === false) {
      return { hint, summary: `${target} already has a pending invitation as ${role}${where}; nothing changed` };
    }

    return { hint, summary: `${target} has a pending invitation as ${role}${where}` };
  }

  const binding = readBindingSummary(result.role_binding);
  if (binding === null) {
    return null;
  }

  if (result.outcome === "already_granted" || created === false) {
    return { summary: `${binding.member} already has the ${binding.role} role${binding.where}; nothing changed` };
  }

  if (result.outcome === "accepted_existing_user" && created === true) {
    return {
      hint: "Run `cmpatch member list` to see the team.",
      summary: `${binding.member} has an account, so the ${binding.role} role${binding.where} was granted at once`,
    };
  }

  return { summary: `${binding.member} has the ${binding.role} role${binding.where}` };
}

/** ` on app <name>` for an app binding or invitation; empty for team-wide. */
function describeSummaryApp(app: unknown): string {
  if (!isRecord(app)) {
    return "";
  }

  const name =
    typeof app.name === "string"
      ? app.name
      : typeof app.id === "string"
        ? app.id
        : undefined;

  return name === undefined ? "" : ` on app ${name}`;
}

function readBindingSummary(
  value: unknown,
): { member: string; role: string; where: string } | null {
  if (!isRecord(value) || !isRecord(value.user) || !isRecord(value.role)) {
    return null;
  }

  const member =
    typeof value.user.email === "string"
      ? value.user.email
      : typeof value.user.id === "string"
        ? value.user.id
        : undefined;
  const role = typeof value.role.key === "string" ? value.role.key : undefined;

  return member === undefined || role === undefined
    ? null
    : { member, role, where: describeSummaryApp(value.app) };
}
