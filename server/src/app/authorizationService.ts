import type { Pool } from "pg";

import type { ControlPlanePrincipal } from "./controlPlaneAuth";
import type {
  AuthorizationResourceScope,
  AuthorizationResult,
  AppId,
  ControlPlaneAction,
  DeploymentId,
  ReleaseId,
  Team,
  TeamId,
  UserAccount,
  UserId,
} from "../domain";
import type { DatabasePool } from "../db";
import {
  mapTeamRow,
  mapUserAccountRow,
  type TeamRow,
  type UserAccountRow,
} from "../repositories/rowMappers";
import { isHonoredInTeam } from "./serviceAccount";

export type ResourceScopeLookupResult =
  | {
      outcome: "found";
      scope: AuthorizationResourceScope;
    }
  | {
      outcome: "not_found";
    };

export type VisibleTeamsResult =
  | {
      outcome: "found";
      teams: Team[];
    }
  | {
      outcome: "account_disabled";
      reason: "user_disabled";
    }
  | {
      outcome: "not_found";
      reason: "user_not_found";
    };

/** The actions a role grant can carry on one team; `instance.read` is not one. */
export type TeamScopedAction = Exclude<ControlPlaneAction, "instance.read">;

/**
 * Every team-scoped action, in the order `resolveTeamAccess` reports them
 * (sorted). A managed-instance `'*'` grant expands into this list.
 */
export const TEAM_SCOPED_ACTIONS: readonly TeamScopedAction[] = (
  Object.keys(
    // One key per team-scoped action: `satisfies` fails the build when an
    // action is added to ControlPlaneAction and not here, so the list cannot
    // silently drop a permission that `authorize` grants.
    {
      "app.create": true,
      "app.manage": true,
      "app.read": true,
      "iam.manage": true,
      "release.deploy": true,
      "release.view": true,
      "slack.manage": true,
      "team.read": true,
      "webhook.manage": true,
    } satisfies Record<TeamScopedAction, true>,
  ) as TeamScopedAction[]
).sort();

export interface TeamAccessRole {
  displayName: string;
  id: string;
  key: string;
}

/**
 * The caller's own access to one team. `roles` are the team role bindings
 * honored for the caller; `permissions` are the team-scoped actions
 * `authorize` grants on that team, which may come from elsewhere (a managed
 * instance grant), so an empty `roles` can come with a full `permissions`.
 */
export type TeamAccessResult =
  | {
      outcome: "found";
      permissions: TeamScopedAction[];
      roles: TeamAccessRole[];
      teamId: TeamId;
    }
  | {
      outcome: "account_disabled";
      reason: "team_disabled" | "user_disabled";
    }
  | {
      outcome: "not_found";
    };

export interface AuthorizationService {
  authorize(
    principal: ControlPlanePrincipal,
    action: ControlPlaneAction,
    scope: AuthorizationResourceScope,
  ): Promise<AuthorizationResult>;
  listVisibleTeams(
    principal: ControlPlanePrincipal,
  ): Promise<VisibleTeamsResult>;
  resolveAppScope(appId: string): Promise<ResourceScopeLookupResult>;
  resolveDeploymentScope(
    deploymentId: string,
  ): Promise<ResourceScopeLookupResult>;
  resolveReleaseScope(releaseId: string): Promise<ResourceScopeLookupResult>;
  resolveTeamScope(teamId: string): Promise<ResourceScopeLookupResult>;
  /**
   * The caller's roles and effective permissions on one team. An active
   * user on an active team with no honored binding is `found` with two
   * empty lists, not `not_found`: `not_found` means the user or the team
   * does not exist.
   */
  resolveTeamAccess(
    principal: ControlPlanePrincipal,
    teamId: string,
  ): Promise<TeamAccessResult>;
}

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

export function createAuthorizationService(
  pool: DatabasePool | Pool,
): AuthorizationService {
  return {
    async authorize(principal, action, scope) {
      if (scope.type === "instance") {
        const user = await getUserById(pool, principal.userId as UserId);
        if (!user) {
          return { outcome: "not_found" };
        }

        if (user.status === "disabled") {
          return { outcome: "account_disabled", reason: "user_disabled" };
        }

        return authorizeInstanceScope(action);
      }

      const subject = await resolveTeamSubject(pool, principal, scope.teamId);
      if (subject.outcome !== "found") {
        return subject;
      }

      if (
        isHonoredInTeam(subject.user, subject.team.id) &&
        (await hasPermission(pool, subject.user.id, subject.team.id, action))
      ) {
        return {
          outcome: "authorized",
        };
      }

      return {
        outcome: "forbidden",
      };
    },

    async resolveTeamAccess(principal, teamId) {
      const subject = await resolveTeamSubject(
        pool,
        principal,
        teamId as TeamId,
      );
      if (subject.outcome !== "found") {
        return subject;
      }

      const { team, user } = subject;
      if (!isHonoredInTeam(user, team.id)) {
        return { outcome: "found", permissions: [], roles: [], teamId: team.id };
      }

      const grants = await listTeamGrants(pool, user.id, team.id);

      return {
        outcome: "found",
        permissions: grants.permissions,
        roles: grants.roles,
        teamId: team.id,
      };
    },

    async listVisibleTeams(principal) {
      const user = await getUserById(pool, principal.userId as UserId);
      if (!user) {
        return {
          outcome: "not_found",
          reason: "user_not_found",
        };
      }

      if (user.status === "disabled") {
        return {
          outcome: "account_disabled",
          reason: "user_disabled",
        };
      }

      const teams = await pool.query<TeamRow>(
        `
          SELECT DISTINCT t.*
          FROM team t
          JOIN membership m ON m.team_id = t.id
          JOIN role_binding rb
            ON rb.principal_type = 'user'
           AND rb.principal_id = m.user_id
           AND rb.scope_type = 'team'
           AND rb.scope_id = t.id
          JOIN role_permission rp
            ON rp.role_definition_id = rb.role_definition_id
           AND rp.action = 'team.read'
          WHERE m.user_id = $1
            AND t.status = 'active'
            AND ($2::text IS NULL OR t.id = $2)
          ORDER BY t.created_at ASC, t.id ASC
        `,
        // A service account sees its owner team only (see isHonoredInTeam).
        [user.id, user.ownerTeamId],
      );

      return {
        outcome: "found",
        teams: teams.rows.map(mapTeamRow),
      };
    },

    async resolveAppScope(appId) {
      const result = await pool.query<{ id: string; team_id: string }>(
        "SELECT id, team_id FROM app WHERE id = $1",
        [appId],
      );
      const row = result.rows[0];

      return row
        ? {
            outcome: "found",
            scope: {
              appId: row.id as AppId,
              teamId: row.team_id as TeamId,
              type: "app",
            },
          }
        : { outcome: "not_found" };
    },

    async resolveDeploymentScope(deploymentId) {
      const result = await pool.query<{ id: string; team_id: string }>(
        "SELECT id, team_id FROM deployment WHERE id = $1",
        [deploymentId],
      );
      const row = result.rows[0];

      return row
        ? {
            outcome: "found",
            scope: {
              deploymentId: row.id as DeploymentId,
              teamId: row.team_id as TeamId,
              type: "deployment",
            },
          }
        : { outcome: "not_found" };
    },

    async resolveReleaseScope(releaseId) {
      const result = await pool.query<{ id: string; team_id: string }>(
        "SELECT id, team_id FROM release WHERE id = $1",
        [releaseId],
      );
      const row = result.rows[0];

      return row
        ? {
            outcome: "found",
            scope: {
              releaseId: row.id as ReleaseId,
              teamId: row.team_id as TeamId,
              type: "release",
            },
          }
        : { outcome: "not_found" };
    },

    async resolveTeamScope(teamId) {
      const team = await getTeamById(pool, teamId as TeamId);

      return team
        ? {
            outcome: "found",
            scope: {
              teamId: team.id,
              type: "team",
            },
          }
        : { outcome: "not_found" };
    },
  };
}

/**
 * Instance-scoped actions have no role bindings in the public schema yet, so
 * the policy is fixed here: every active account may read instance-level
 * status; nothing else is granted. When instance roles land, replace this
 * with a role_permission lookup (managed hosting already layers its system-
 * admin grants on top of a "forbidden" verdict, so tightening here is safe).
 */
function authorizeInstanceScope(
  action: ControlPlaneAction,
): AuthorizationResult {
  if (action === "instance.read") {
    return { outcome: "authorized" };
  }

  return { outcome: "forbidden" };
}

async function getUserById(
  pool: Queryable,
  userId: UserId,
): Promise<UserAccount | null> {
  const result = await pool.query<UserAccountRow>(
    "SELECT * FROM user_account WHERE id = $1",
    [userId],
  );

  return result.rows[0] ? mapUserAccountRow(result.rows[0]) : null;
}

async function getTeamById(
  pool: Queryable,
  teamId: TeamId,
): Promise<Team | null> {
  const result = await pool.query<TeamRow>(
    "SELECT * FROM team WHERE id = $1",
    [teamId],
  );

  return result.rows[0] ? mapTeamRow(result.rows[0]) : null;
}

/**
 * The user and team checks `authorize` and `resolveTeamAccess` share, in the
 * order `authorize` has always made them: unknown user, disabled user,
 * unknown team, disabled team.
 */
async function resolveTeamSubject(
  pool: Queryable,
  principal: ControlPlanePrincipal,
  teamId: TeamId,
): Promise<
  | { outcome: "found"; team: Team; user: UserAccount }
  | { outcome: "account_disabled"; reason: "team_disabled" | "user_disabled" }
  | { outcome: "not_found" }
> {
  const user = await getUserById(pool, principal.userId as UserId);
  if (!user) {
    return { outcome: "not_found" };
  }

  if (user.status === "disabled") {
    return { outcome: "account_disabled", reason: "user_disabled" };
  }

  const team = await getTeamById(pool, teamId);
  if (!team) {
    return { outcome: "not_found" };
  }

  if (team.status === "disabled") {
    return { outcome: "account_disabled", reason: "team_disabled" };
  }

  return { outcome: "found", team, user };
}

/**
 * The user's team role bindings, reached through a membership row. Both the
 * single-action check and the own-access read join through this, so they
 * cannot disagree about which bindings count.
 */
const TEAM_ROLE_BINDINGS_SQL = `
  FROM membership m
  JOIN role_binding rb
    ON rb.principal_type = 'user'
   AND rb.principal_id = m.user_id
   AND rb.scope_type = 'team'
   AND rb.scope_id = m.team_id
  JOIN role_definition rd
    ON rd.id = rb.role_definition_id
`;

async function hasPermission(
  pool: Queryable,
  userId: UserId,
  teamId: TeamId,
  action: ControlPlaneAction,
): Promise<boolean> {
  const result = await pool.query<{ allowed: number }>(
    `
      SELECT 1 AS allowed
      ${TEAM_ROLE_BINDINGS_SQL}
      JOIN role_permission rp
        ON rp.role_definition_id = rb.role_definition_id
       AND rp.action = $3
      WHERE m.user_id = $1
        AND m.team_id = $2
      LIMIT 1
    `,
    [userId, teamId, action],
  );

  return result.rows[0] !== undefined;
}

/**
 * The roles the user holds on the team, and the union of their team-scoped
 * permissions. A role without any permission is still listed.
 */
async function listTeamGrants(
  pool: Queryable,
  userId: UserId,
  teamId: TeamId,
): Promise<{ permissions: TeamScopedAction[]; roles: TeamAccessRole[] }> {
  const result = await pool.query<{
    action: string | null;
    display_name: string;
    id: string;
    key: string;
  }>(
    `
      SELECT rd.id, rd.key, rd.display_name, rp.action
      ${TEAM_ROLE_BINDINGS_SQL}
      LEFT JOIN role_permission rp
        ON rp.role_definition_id = rd.id
      WHERE m.user_id = $1
        AND m.team_id = $2
    `,
    [userId, teamId],
  );

  const roles = new Map<string, TeamAccessRole>();
  const actions = new Set<string>();
  for (const row of result.rows) {
    roles.set(row.id, {
      displayName: row.display_name,
      id: row.id,
      key: row.key,
    });
    if (row.action !== null) {
      actions.add(row.action);
    }
  }

  return {
    permissions: TEAM_SCOPED_ACTIONS.filter((action) => actions.has(action)),
    roles: [...roles.values()].sort(compareRoles),
  };
}

// By key, then id (a team-custom role may share a key with a system role).
function compareRoles(left: TeamAccessRole, right: TeamAccessRole): number {
  return compareText(left.key, right.key) || compareText(left.id, right.id);
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}
