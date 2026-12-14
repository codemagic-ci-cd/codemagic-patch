import type { Pool } from "pg";

import type {
  AppId,
  ApiTokenId,
  ApiTokenMetadata,
  ControlPlaneAction,
  MembershipId,
  OAuthSessionId,
  RoleBindingId,
  RoleDefinition,
  RoleDefinitionId,
  RoleBindingRestriction,
  TeamId,
  UserAccount,
  UserId,
} from "../domain";
import type { DatabasePool } from "../db";
import { canonicalizeEmail } from "../app/email";
import { withTransaction } from "../db";
import {
  insertApiTokenFromSession,
  revokeUserCredentials,
} from "./credentialGeneration";
import { isAppScopedRole } from "../app/appScope";
import { isHonoredInTeam } from "../app/serviceAccount";
import {
  mapApiTokenRow,
  mapRoleBindingRow,
  mapRoleDefinitionRow,
  mapUserAccountRow,
  type RoleBindingRow,
  type RoleDefinitionRow,
  type UserAccountRow,
} from "./rowMappers";

const OWNER_ROLE_DEFINITION_ID = "role_owner";

export interface IamRoleWithPermissions {
  role: RoleDefinition;
  permissions: ControlPlaneAction[];
}

export interface IamRoleBinding {
  id: RoleBindingId;
  principalType: "user";
  user: Pick<UserAccount, "displayName" | "email" | "id" | "ownerTeamId">;
  role: Pick<RoleDefinition, "displayName" | "id" | "key">;
  /** The team the binding is in: its scope, or its app's team. */
  teamId: TeamId;
  scope:
    | {
        type: "team";
        id: TeamId;
      }
    | {
        type: "app";
        id: AppId;
        appName: string;
      };
  createdAt: Date;
  createdBy: UserId | null;
}

export interface GrantTeamRoleBindingInput {
  /** Grant the role on this app of the team only; null grants it team-wide. */
  appId: AppId | null;
  bindingId: RoleBindingId;
  createdAt: Date;
  createdBy: UserId;
  membershipId: MembershipId;
  roleId: RoleDefinitionId;
  teamId: TeamId;
  userSelector:
    | {
        type: "userId";
        userId: UserId;
      }
    | {
        type: "email";
        email: string;
      };
}

export type GrantTeamRoleBindingResult =
  | {
      membershipCreated: boolean;
      outcome: "created" | "already_exists";
      roleBinding: IamRoleBinding;
    }
  | {
      outcome: "not_found";
      reason:
        | "app_not_found"
        | "role_not_found"
        | "team_not_found"
        | "user_not_found";
    }
  | {
      outcome: "account_disabled";
      reason: "team_disabled" | "user_disabled";
    }
  | {
      outcome: "role_not_supported";
    }
  | {
      /** Only viewer and developer can be granted on one app. */
      outcome: "app_scope_role_not_supported";
    }
  | {
      /** A service account owned by another team; see app/serviceAccount.ts. */
      outcome: "service_account_other_team";
    };

export interface ProvisionUserInput {
  /** Grant the role on this app of the team only; null grants it team-wide. */
  appId: AppId | null;
  bindingId: RoleBindingId;
  createdAt: Date;
  /** The provisioning admin, who is also the token's issuer. */
  createdBy: UserId;
  displayName: string | null;
  email: string;
  /** The admin's session; the token is minted only while it is live. */
  issuingSessionId: OAuthSessionId;
  membershipId: MembershipId;
  roleId: RoleDefinitionId;
  teamId: TeamId;
  token: {
    displayName: string;
    expiresAt: Date | null;
    id: ApiTokenId;
    maskedPrefix: string;
    tokenHash: string;
  };
  userId: UserId;
}

export type ProvisionUserResult =
  | {
      apiToken: ApiTokenMetadata;
      membershipCreated: boolean;
      outcome: "provisioned";
      roleBinding: IamRoleBinding;
      user: UserAccount;
    }
  | {
      outcome: "user_exists";
    }
  | Exclude<TeamRoleRejection, null>
  | {
      /** The admin's session ended after it authenticated; nothing was kept. */
      outcome: "session_revoked";
    };

export interface RotateServiceAccountTokenInput {
  createdAt: Date;
  /** The rotating admin, who is also the token's issuer. */
  issuedBy: UserId;
  /** The admin's session; the token is minted only while it is live. */
  issuingSessionId: OAuthSessionId;
  teamId: TeamId;
  token: {
    /** Null names the token after the account. */
    displayName: string | null;
    expiresAt: Date | null;
    id: ApiTokenId;
    maskedPrefix: string;
    tokenHash: string;
  };
  userId: UserId;
}

export type RotateServiceAccountTokenResult =
  | {
      apiToken: ApiTokenMetadata;
      outcome: "rotated";
      revokedApiTokenCount: number;
      user: UserAccount;
    }
  | {
      /** Not a service account this team owns; an unknown id answers the same. */
      outcome: "not_found";
      reason: "user_not_found";
    }
  | {
      outcome: "account_disabled";
      reason: "user_disabled";
    }
  | {
      /** The admin's session ended after it authenticated; nothing changed. */
      outcome: "session_revoked";
    };

type TeamRoleRejection =
  | {
      outcome: "not_found";
      reason: "app_not_found" | "role_not_found" | "team_not_found";
    }
  | {
      outcome: "account_disabled";
      reason: "team_disabled";
    }
  | {
      outcome: "role_not_supported";
    }
  | {
      outcome: "app_scope_role_not_supported";
    }
  | null;

export type DeleteTeamRoleBindingResult =
  | {
      membershipRemoved: boolean;
      outcome: "deleted";
      roleBinding: IamRoleBinding;
    }
  | {
      outcome: "not_found";
      reason: "role_binding_not_found";
    }
  | {
      outcome: "last_owner";
    };

export interface UpdateTeamRoleBindingInput {
  bindingId: RoleBindingId;
  roleId: RoleDefinitionId;
}

export type UpdateTeamRoleBindingResult =
  | {
      outcome: "updated";
      previousRole: IamRoleBinding["role"];
      roleBinding: IamRoleBinding;
    }
  | {
      outcome: "unchanged";
      roleBinding: IamRoleBinding;
    }
  | {
      outcome: "not_found";
      reason: "role_binding_not_found" | "role_not_found";
    }
  | {
      outcome: "role_binding_exists";
      roleBinding: IamRoleBinding;
    }
  | {
      outcome: "last_owner";
    }
  | {
      outcome: "role_not_supported";
    }
  | {
      /** An app binding can only hold viewer or developer. */
      outcome: "app_scope_role_not_supported";
    };

export type GetTeamRoleBindingResult =
  | {
      outcome: "found";
      roleBinding: IamRoleBinding;
    }
  | {
      outcome: "not_found";
      reason: "role_binding_not_found";
    };

/** A binding as the member list reports it, with what cannot be done to it. */
export interface IamListedRoleBinding extends IamRoleBinding {
  restriction: RoleBindingRestriction | null;
}

export type ListTeamRoleBindingsResult =
  | {
      outcome: "found";
      roleBindings: IamListedRoleBinding[];
    }
  | {
      outcome: "not_found";
      reason: "team_not_found";
    };

export interface IamRepository {
  deleteTeamRoleBinding(
    bindingId: RoleBindingId,
  ): Promise<DeleteTeamRoleBindingResult>;
  getTeamRoleBinding(bindingId: RoleBindingId): Promise<GetTeamRoleBindingResult>;
  grantTeamRoleBinding(
    input: GrantTeamRoleBindingInput,
  ): Promise<GrantTeamRoleBindingResult>;
  listSystemRoles(): Promise<IamRoleWithPermissions[]>;
  listTeamRoleBindings(teamId: TeamId): Promise<ListTeamRoleBindingsResult>;
  /**
   * Creates a brand-new account, grants it the team role and mints its first
   * API token, in one transaction: any refusal leaves nothing behind.
   */
  provisionUser(input: ProvisionUserInput): Promise<ProvisionUserResult>;
  /**
   * Replaces a service account's token: every earlier credential of the
   * account ends and one new token is issued, in one transaction. A refusal
   * leaves the account exactly as it was.
   */
  rotateServiceAccountToken(
    input: RotateServiceAccountTokenInput,
  ): Promise<RotateServiceAccountTokenResult>;
  updateTeamRoleBinding(
    input: UpdateTeamRoleBindingInput,
  ): Promise<UpdateTeamRoleBindingResult>;
}

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

interface RoleWithPermissionsRow extends RoleDefinitionRow {
  permissions: ControlPlaneAction[];
}

export interface RoleBindingDetailsRow extends RoleBindingRow {
  app_name: string | null;
  binding_team_id: string;
  role_display_name: string;
  role_key: string;
  user_display_name: string | null;
  user_email: string;
  user_owner_team_id: string | null;
}

/**
 * A role binding with its role, user and, for an app binding, the app and
 * the app's team (`binding_team_id`). An app binding whose app no longer
 * exists is left out: it grants nothing (authorizationService joins the app
 * the same way).
 */
const BINDING_TEAM_ID_SQL =
  "CASE rb.scope_type WHEN 'app' THEN a.team_id ELSE rb.scope_id END";

function roleBindingDetailsSql(extraColumns = ""): string {
  return `
  SELECT
    rb.*,
    rd.key AS role_key,
    rd.display_name AS role_display_name,
    u.email AS user_email,
    u.display_name AS user_display_name,
    u.owner_team_id AS user_owner_team_id,
    u.status AS user_status,
    a.name AS app_name,
    ${BINDING_TEAM_ID_SQL} AS binding_team_id${extraColumns}
  FROM role_binding rb
  JOIN role_definition rd ON rd.id = rb.role_definition_id
  JOIN user_account u ON u.id = rb.principal_id
  LEFT JOIN app a ON rb.scope_type = 'app' AND a.id = rb.scope_id
  WHERE rb.principal_type = 'user'
    AND (
      rb.scope_type = 'team'
      OR (rb.scope_type = 'app' AND a.id IS NOT NULL)
    )
`;
}

const ROLE_BINDING_DETAILS_SQL = roleBindingDetailsSql();

export function createPostgresIamRepository(
  pool: DatabasePool | Pool,
): IamRepository {
  return {
    async deleteTeamRoleBinding(bindingId) {
      return withTransaction(pool, async (client) => {
        // Lock order (see holdMembership): the membership before the binding.
        // Read the binding unlocked to find whose membership to lock, then
        // lock and read it again: a move or delete of its app may have
        // removed it while this waited.
        const unlocked = await getTeamRoleBindingById(client, bindingId);

        if (!unlocked) {
          return {
            outcome: "not_found",
            reason: "role_binding_not_found",
          };
        }

        const teamId = unlocked.binding_team_id as TeamId;
        await lockMemberships(client, {
          teamId,
          userIds: [unlocked.principal_id as UserId],
        });
        const existing = await getTeamRoleBindingForUpdate(client, bindingId);

        // A binding never changes team or user; only its app's move, which
        // deletes it, could have made it stale.
        if (!existing || existing.binding_team_id !== teamId) {
          return {
            outcome: "not_found",
            reason: "role_binding_not_found",
          };
        }

        if (isCountedOwner(existing)) {
          const activeOwnerBindings = await lockActiveOwnerBindings(
            client,
            teamId,
          );

          if (activeOwnerBindings.length <= 1) {
            return {
              outcome: "last_owner",
            };
          }
        }

        await client.query("DELETE FROM role_binding WHERE id = $1", [
          bindingId,
        ]);

        const membershipRemoved = await removeMembershipIfNoBindings(client, {
          teamId,
          userId: existing.principal_id as UserId,
        });

        return {
          membershipRemoved,
          outcome: "deleted",
          roleBinding: toIamRoleBinding(existing),
        };
      });
    },

    async getTeamRoleBinding(bindingId) {
      const existing = await getTeamRoleBindingById(pool, bindingId);

      if (!existing) {
        return {
          outcome: "not_found",
          reason: "role_binding_not_found",
        };
      }

      return {
        outcome: "found",
        roleBinding: toIamRoleBinding(existing),
      };
    },

    async grantTeamRoleBinding(input) {
      return withTransaction(pool, async (client) => {
        const user = await getUserForSelector(client, input.userSelector);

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

        const rejected = await checkTeamRole(
          client,
          input.teamId,
          input.roleId,
          input.appId,
        );
        if (rejected) {
          return rejected;
        }

        // Refused for the admin's sake: the binding would grant nothing.
        if (!isHonoredInTeam(user, input.teamId)) {
          return {
            outcome: "service_account_other_team",
          };
        }

        const granted = await grantCheckedTeamRole(client, {
          ...input,
          userId: user.id,
        });

        return {
          membershipCreated: granted.membershipCreated,
          outcome: granted.bindingInserted ? "created" : "already_exists",
          roleBinding: granted.roleBinding,
        };
      });
    },

    async listSystemRoles() {
      const result = await pool.query<RoleWithPermissionsRow>(
        `
          SELECT
            rd.*,
            COALESCE(
              array_agg(rp.action ORDER BY rp.action)
                FILTER (WHERE rp.action IS NOT NULL),
              ARRAY[]::TEXT[]
            ) AS permissions
          FROM role_definition rd
          LEFT JOIN role_permission rp ON rp.role_definition_id = rd.id
          WHERE rd.team_id IS NULL
            AND rd.is_system = true
          GROUP BY rd.id
          ORDER BY rd.key ASC
        `,
      );

      return result.rows.map((row) => ({
        permissions: row.permissions,
        role: mapRoleDefinitionRow(row),
      }));
    },

    async listTeamRoleBindings(teamId) {
      const team = await pool.query<{ id: string }>(
        "SELECT id FROM team WHERE id = $1",
        [teamId],
      );

      if (!team.rows[0]) {
        return {
          outcome: "not_found",
          reason: "team_not_found",
        };
      }

      // The owners are counted in the same statement, without a lock: the
      // list is advice, and the mutations recount under their lock.
      // Team bindings and bindings on the team's apps; a member's team
      // bindings first, then theirs on apps by app name.
      const result = await pool.query<
        RoleBindingDetailsRow & {
          counted_owner: boolean;
          counted_owner_count: string;
        }
      >(
        `
          ${roleBindingDetailsSql(`,
            ${COUNTED_OWNER_SQL} AS counted_owner,
            COUNT(*) FILTER (WHERE ${COUNTED_OWNER_SQL}) OVER () AS counted_owner_count`)}
            AND ${BINDING_TEAM_ID_SQL} = $1
          ORDER BY
            user_email ASC,
            rb.scope_type DESC,
            app_name ASC NULLS FIRST,
            role_key ASC,
            rb.id ASC
        `,
        [teamId, OWNER_ROLE_DEFINITION_ID],
      );

      return {
        outcome: "found",
        roleBindings: result.rows.map((row) => ({
          ...toIamRoleBinding(row),
          restriction:
            row.counted_owner && Number(row.counted_owner_count) <= 1
              ? LAST_OWNER_RESTRICTION
              : null,
        })),
      };
    },

    async provisionUser(input) {
      try {
        return await withTransaction(pool, async (client) => {
          const rejected = await checkTeamRole(
            client,
            input.teamId,
            input.roleId,
            input.appId,
          );
          if (rejected) {
            return rejected;
          }

          // Provisioning mints a usable credential, so it is limited to
          // brand-new accounts: minting one for an existing user would let a
          // team admin impersonate them across every team they belong to.
          const userRow = await client.query<UserAccountRow>(
            `
              INSERT INTO user_account (
                id,
                email,
                display_name,
                owner_team_id,
                created_at,
                updated_at
              ) VALUES ($1, $2, $3, $5, $4, $4)
              ON CONFLICT (email) DO NOTHING
              RETURNING *
            `,
            [
              input.userId,
              canonicalizeEmail(input.email),
              input.displayName,
              input.createdAt,
              input.teamId,
            ],
          );
          if (!userRow.rows[0]) {
            return {
              outcome: "user_exists",
            };
          }

          const user = mapUserAccountRow(userRow.rows[0]);
          const granted = await grantCheckedTeamRole(client, {
            ...input,
            userId: user.id,
          });
          const token = await insertApiTokenFromSession(client, {
            ...input.token,
            createdAt: input.createdAt,
            issuingSession: {
              id: input.issuingSessionId,
              userId: input.createdBy,
            },
            ownerId: user.id,
          });
          if (!token) {
            throw new IssueRefused();
          }

          return {
            apiToken: mapApiTokenRow(token),
            membershipCreated: granted.membershipCreated,
            outcome: "provisioned",
            roleBinding: granted.roleBinding,
            user,
          };
        });
      } catch (error) {
        if (error instanceof IssueRefused) {
          return {
            outcome: "session_revoked",
          };
        }

        throw error;
      }
    },

    async rotateServiceAccountToken(input) {
      try {
        return await withTransaction(pool, async (client) => {
          // The row lock orders this against identity linking, which clears
          // the ownership, and against a second rotation. Eligibility is
          // decided under it, before anything is changed.
          const target = await client.query<UserAccountRow>(
            `
              SELECT *
              FROM user_account
              WHERE id = $1
                AND owner_team_id = $2
              FOR NO KEY UPDATE
            `,
            [input.userId, input.teamId],
          );
          const row = target.rows[0];
          if (!row) {
            return {
              outcome: "not_found",
              reason: "user_not_found",
            };
          }

          if (row.status === "disabled") {
            return {
              outcome: "account_disabled",
              reason: "user_disabled",
            };
          }

          await client.query(
            `
              UPDATE user_account
              SET credential_generation = credential_generation + 1,
                  updated_at = $2
              WHERE id = $1
            `,
            [input.userId, input.createdAt],
          );
          const revoked = await revokeUserCredentials(
            client,
            input.userId,
            input.createdAt,
          );
          const token = await insertApiTokenFromSession(client, {
            ...input.token,
            createdAt: input.createdAt,
            displayName: input.token.displayName ?? `${row.email} (rotated)`,
            issuingSession: {
              id: input.issuingSessionId,
              userId: input.issuedBy,
            },
            ownerId: input.userId,
          });
          if (!token) {
            throw new IssueRefused();
          }

          return {
            apiToken: mapApiTokenRow(token),
            outcome: "rotated",
            revokedApiTokenCount: revoked.apiTokenCount,
            user: mapUserAccountRow(row),
          };
        });
      } catch (error) {
        if (error instanceof IssueRefused) {
          return {
            outcome: "session_revoked",
          };
        }

        throw error;
      }
    },

    async updateTeamRoleBinding(input) {
      return withTransaction(pool, async (client) => {
        const existing = await getTeamRoleBindingForUpdate(
          client,
          input.bindingId,
        );

        if (!existing) {
          return {
            outcome: "not_found",
            reason: "role_binding_not_found",
          };
        }

        if (existing.role_definition_id === input.roleId) {
          return {
            outcome: "unchanged",
            roleBinding: toIamRoleBinding(existing),
          };
        }

        const role = await getRoleDefinition(client, input.roleId);

        if (!role) {
          return {
            outcome: "not_found",
            reason: "role_not_found",
          };
        }

        if (!role.isSystem || role.teamId !== null) {
          return {
            outcome: "role_not_supported",
          };
        }

        if (existing.scope_type === "app" && !isAppScopedRole(role.id)) {
          return {
            outcome: "app_scope_role_not_supported",
          };
        }

        const teamId = existing.binding_team_id as TeamId;

        if (isCountedOwner(existing)) {
          const activeOwnerBindings = await lockActiveOwnerBindings(
            client,
            teamId,
          );

          if (activeOwnerBindings.length <= 1) {
            return {
              outcome: "last_owner",
            };
          }
        }

        const conflicting = await getTeamRoleBindingByUnique(client, {
          roleId: input.roleId,
          scopeId: existing.scope_id,
          scopeType: existing.scope_type,
          userId: existing.principal_id as UserId,
        });

        if (conflicting) {
          return {
            outcome: "role_binding_exists",
            roleBinding: toIamRoleBinding(conflicting),
          };
        }

        await client.query(
          "UPDATE role_binding SET role_definition_id = $1 WHERE id = $2",
          [input.roleId, input.bindingId],
        );

        const updated = await getTeamRoleBindingById(client, input.bindingId);

        return {
          outcome: "updated",
          previousRole: toIamRoleBinding(existing).role,
          roleBinding: toIamRoleBinding(
            requireValue(updated, "role_binding"),
          ),
        };
      });
    },
  };
}

/**
 * Thrown to roll back a transaction whose token the guard refused. Returning
 * a refusal instead would commit what the transaction had already written.
 */
class IssueRefused extends Error {}

async function checkTeamRole(
  client: Queryable,
  teamId: TeamId,
  roleId: RoleDefinitionId,
  appId: AppId | null,
): Promise<TeamRoleRejection> {
  const team = await client.query<{ id: string; status: string }>(
    "SELECT id, status FROM team WHERE id = $1",
    [teamId],
  );
  const teamRow = team.rows[0];

  if (!teamRow) {
    return {
      outcome: "not_found",
      reason: "team_not_found",
    };
  }

  if (teamRow.status === "disabled") {
    return {
      outcome: "account_disabled",
      reason: "team_disabled",
    };
  }

  const role = await getRoleDefinition(client, roleId);

  if (!role) {
    return {
      outcome: "not_found",
      reason: "role_not_found",
    };
  }

  if (!role.isSystem || role.teamId !== null) {
    return {
      outcome: "role_not_supported",
    };
  }

  if (appId === null) {
    return null;
  }

  // The app must be one of this team's: an app binding counts only in its
  // app's team (see authorizationService).
  if (!(await lockAppInTeam(client, appId, teamId))) {
    return {
      outcome: "not_found",
      reason: "app_not_found",
    };
  }

  if (!isAppScopedRole(role.id)) {
    return {
      outcome: "app_scope_role_not_supported",
    };
  }

  return null;
}

/** After checkTeamRole accepted the team, the role and the app. */
async function grantCheckedTeamRole(
  client: Queryable,
  input: {
    appId: AppId | null;
    bindingId: RoleBindingId;
    createdAt: Date;
    createdBy: UserId;
    membershipId: MembershipId;
    roleId: RoleDefinitionId;
    teamId: TeamId;
    userId: UserId;
  },
): Promise<{
  bindingInserted: boolean;
  membershipCreated: boolean;
  roleBinding: IamRoleBinding;
}> {
  const membershipCreated = await holdMembership(client, {
    createdAt: input.createdAt,
    id: input.membershipId,
    teamId: input.teamId,
    userId: input.userId,
  });
  const scope = bindingScope(input);
  const bindingInserted = await insertRoleBindingIfMissing(client, {
    ...input,
    ...scope,
  });
  const roleBinding = await getTeamRoleBindingByUnique(client, {
    ...scope,
    roleId: input.roleId,
    userId: input.userId,
  });

  return {
    bindingInserted,
    membershipCreated,
    roleBinding: toIamRoleBinding(requireValue(roleBinding, "role_binding")),
  };
}

export type RoleBindingScopeColumns = {
  scopeId: string;
  scopeType: "app" | "team";
};

export function bindingScope(input: {
  appId: AppId | null;
  teamId: TeamId;
}): RoleBindingScopeColumns {
  return input.appId === null
    ? { scopeId: input.teamId, scopeType: "team" }
    : { scopeId: input.appId, scopeType: "app" };
}

async function getTeamRoleBindingById(
  pool: Queryable,
  bindingId: RoleBindingId,
): Promise<RoleBindingDetailsRow | null> {
  const result = await pool.query<RoleBindingDetailsRow>(
    `${ROLE_BINDING_DETAILS_SQL} AND rb.id = $1`,
    [bindingId],
  );

  return result.rows[0] ?? null;
}

type LockedRoleBindingRow = RoleBindingDetailsRow & {
  user_status: UserAccount["status"];
};

async function getTeamRoleBindingForUpdate(
  pool: Queryable,
  bindingId: RoleBindingId,
): Promise<LockedRoleBindingRow | null> {
  const result = await pool.query<LockedRoleBindingRow>(
    `${ROLE_BINDING_DETAILS_SQL} AND rb.id = $1 FOR UPDATE OF rb`,
    [bindingId],
  );

  return result.rows[0] ?? null;
}

export async function getTeamRoleBindingByUnique(
  pool: Queryable,
  input: RoleBindingScopeColumns & {
    roleId: RoleDefinitionId;
    userId: UserId;
  },
): Promise<RoleBindingDetailsRow | null> {
  const result = await pool.query<RoleBindingDetailsRow>(
    `
      ${ROLE_BINDING_DETAILS_SQL}
        AND rb.principal_id = $1
        AND rb.role_definition_id = $2
        AND rb.scope_type = $3
        AND rb.scope_id = $4
    `,
    [input.userId, input.roleId, input.scopeType, input.scopeId],
  );

  return result.rows[0] ?? null;
}

/**
 * Whether the last-owner guard counts this binding: an active owner's team
 * binding, honored in its team (COUNTED_OWNER_SQL in TypeScript). An app
 * binding never holds the owner role.
 */
function isCountedOwner(existing: LockedRoleBindingRow): boolean {
  return (
    existing.scope_type === "team" &&
    existing.role_definition_id === OWNER_ROLE_DEFINITION_ID &&
    existing.user_status === "active" &&
    isHonoredInTeam(
      { ownerTeamId: existing.user_owner_team_id as TeamId | null },
      existing.scope_id,
    )
  );
}

/**
 * Removes the user's membership of the team once they hold no binding in it:
 * neither a team binding nor one on any of the team's apps. Returns whether a
 * membership row was deleted.
 */
/**
 * Whether the app is in the team, holding a share lock on its row until the
 * transaction ends. Moving or deleting an app locks the row for update first
 * and then removes the app's bindings, so a grant on the app either sees the
 * move and is refused, or commits first and is removed by it; it never lands
 * after the cleanup in the app's new team.
 */
export async function lockAppInTeam(
  client: Queryable,
  appId: AppId,
  teamId: TeamId,
): Promise<boolean> {
  const result = await client.query<{ id: string }>(
    "SELECT id FROM app WHERE id = $1 AND team_id = $2 FOR SHARE",
    [appId, teamId],
  );

  return result.rows[0] !== undefined;
}

/**
 * Deletes the membership if the user has no binding left in the team. The
 * caller must already hold the membership lock (lockMemberships) from before
 * it removed the binding; this statement then runs after any grant that held
 * the lock has committed, so it sees that grant's binding.
 */
export async function removeMembershipIfNoBindings(
  client: Queryable,
  input: { teamId: TeamId; userId: UserId },
): Promise<boolean> {
  const deleted = await client.query<{ id: string }>(
    `
      DELETE FROM membership m
      WHERE m.team_id = $1
        AND m.user_id = $2
        AND NOT EXISTS (
          SELECT 1
          FROM role_binding rb
          WHERE rb.principal_type = 'user'
            AND rb.principal_id = m.user_id
            AND (
              (rb.scope_type = 'team' AND rb.scope_id = m.team_id)
              OR (
                rb.scope_type = 'app'
                AND EXISTS (
                  SELECT 1 FROM app a
                  WHERE a.id = rb.scope_id
                    AND a.team_id = m.team_id
                )
              )
            )
        )
      RETURNING m.id
    `,
    [input.teamId, input.userId],
  );

  return deleted.rows[0] !== undefined;
}

async function getUserForSelector(
  pool: Queryable,
  selector: GrantTeamRoleBindingInput["userSelector"],
): Promise<UserAccount | null> {
  const result = await pool.query<UserAccountRow>(
    selector.type === "email"
      ? "SELECT * FROM user_account WHERE email = $1"
      : "SELECT * FROM user_account WHERE id = $1",
    [
      selector.type === "email"
        ? canonicalizeEmail(selector.email)
        : selector.userId,
    ],
  );

  return result.rows[0] ? mapUserAccountRow(result.rows[0]) : null;
}

async function getRoleDefinition(
  pool: Queryable,
  roleId: RoleDefinitionId,
): Promise<RoleDefinition | null> {
  const result = await pool.query<RoleDefinitionRow>(
    "SELECT * FROM role_definition WHERE id = $1",
    [roleId],
  );

  return result.rows[0] ? mapRoleDefinitionRow(result.rows[0]) : null;
}

/**
 * Creates the user's membership in the team if it is missing, and in either
 * case holds its row lock until the transaction ends. Every write that adds
 * a role binding calls this before inserting the binding, and every write
 * that removes bindings locks the same row first (lockMembership), so a
 * grant and a cleanup of the same user in the same team run one after the
 * other: cleanup cannot delete a membership a binding is being added under.
 *
 * Lock order: app row, then membership, then role binding.
 *
 * Returns true when the membership was created.
 */
export async function holdMembership(
  pool: Queryable,
  input: {
    createdAt: Date;
    id: MembershipId;
    teamId: TeamId;
    userId: UserId;
  },
): Promise<boolean> {
  // DO UPDATE, not DO NOTHING: it locks an existing row, and if a cleanup
  // deleted that row first, it waits for the cleanup and inserts afresh.
  const result = await pool.query<{ inserted: boolean }>(
    `
      INSERT INTO membership (id, team_id, user_id, created_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (team_id, user_id) DO UPDATE SET team_id = EXCLUDED.team_id
      RETURNING (xmax = 0) AS inserted
    `,
    [input.id, input.teamId, input.userId, input.createdAt],
  );

  return result.rows[0]?.inserted === true;
}

/**
 * Locks the users' memberships in the team, in user id order, before any of
 * their bindings there is removed. See holdMembership.
 */
export async function lockMemberships(
  client: Queryable,
  input: { teamId: TeamId; userIds: readonly UserId[] },
): Promise<void> {
  if (input.userIds.length === 0) {
    return;
  }

  await client.query(
    `
      SELECT id FROM membership
      WHERE team_id = $1 AND user_id = ANY($2::text[])
      ORDER BY user_id
      FOR UPDATE
    `,
    [input.teamId, [...input.userIds]],
  );
}

export async function insertRoleBindingIfMissing(
  pool: Queryable,
  input: RoleBindingScopeColumns & {
    bindingId: RoleBindingId;
    createdAt: Date;
    /** Null for a binding a system-created invitation grants. */
    createdBy: UserId | null;
    roleId: RoleDefinitionId;
    userId: UserId;
  },
): Promise<boolean> {
  const result = await pool.query<{ id: string }>(
    `
      INSERT INTO role_binding (
        id,
        principal_type,
        principal_id,
        role_definition_id,
        scope_type,
        scope_id,
        created_at,
        created_by
      ) VALUES ($1, 'user', $2, $3, $7, $4, $5, $6)
      ON CONFLICT (
        principal_type,
        principal_id,
        role_definition_id,
        scope_type,
        scope_id
      ) DO NOTHING
      RETURNING id
    `,
    [
      input.bindingId,
      input.userId,
      input.roleId,
      input.scopeId,
      input.createdAt,
      input.createdBy,
      input.scopeType,
    ],
  );

  return result.rows[0] !== undefined;
}

/**
 * The owners the last-owner guard counts: active, and honored in this team.
 * An owner binding held by another team's service account grants nothing
 * (see app/serviceAccount.ts), so it is not an owner to be left with.
 *
 * Over a role binding `rb` and its user `u`, with the owner role id as
 * `$2`. Both the guard (lockActiveOwnerBindings) and the member list's
 * restriction use it, so the list cannot promise what the guard refuses.
 */
const COUNTED_OWNER_SQL = `(
  rb.scope_type = 'team'
  AND rb.role_definition_id = $2
  AND u.status = 'active'
  AND (u.owner_team_id IS NULL OR u.owner_team_id = rb.scope_id)
)`;

const LAST_OWNER_RESTRICTION: RoleBindingRestriction = {
  blocked: ["remove", "change_role"],
  code: "last_owner",
  detail:
    "This is the team's only owner. Make another member an owner before removing this one or changing its role.",
};

async function lockActiveOwnerBindings(
  pool: Queryable,
  teamId: TeamId,
): Promise<Array<{ id: string }>> {
  const result = await pool.query<{ id: string }>(
    `
      SELECT rb.id
      FROM role_binding rb
      JOIN user_account u ON u.id = rb.principal_id
      WHERE rb.principal_type = 'user'
        AND rb.scope_type = 'team'
        AND rb.scope_id = $1
        AND ${COUNTED_OWNER_SQL}
      FOR UPDATE OF rb
    `,
    [teamId, OWNER_ROLE_DEFINITION_ID],
  );

  return result.rows;
}

export function toIamRoleBinding(row: RoleBindingDetailsRow): IamRoleBinding {
  const binding = mapRoleBindingRow(row);
  const scope: IamRoleBinding["scope"] =
    binding.scopeType === "app"
      ? {
          appName: requireValue(row.app_name, "app"),
          id: binding.scopeId as AppId,
          type: "app",
        }
      : { id: binding.scopeId as TeamId, type: "team" };

  return {
    createdAt: binding.createdAt,
    createdBy: binding.createdBy,
    id: binding.id,
    principalType: binding.principalType,
    role: {
      displayName: row.role_display_name,
      id: binding.roleDefinitionId,
      key: row.role_key,
    },
    scope,
    teamId: row.binding_team_id as TeamId,
    user: {
      displayName: row.user_display_name,
      email: row.user_email,
      id: binding.principalId,
      ownerTeamId: row.user_owner_team_id as TeamId | null,
    },
  };
}

function requireValue<T>(value: T | null, name: string): T {
  if (!value) {
    throw new Error(`expected ${name} row to be returned`);
  }

  return value;
}

/**
 * Ends the app-scoped access to one app when it leaves its team (transfer)
 * or is deleted: deletes the app's role bindings, revokes its pending
 * invitations, and removes the membership of anyone left with no binding in
 * `teamId`, the team the app was in. Run in the transaction that moves or
 * deletes the app, after the app row has changed.
 */
export async function removeAppScopedAccess(
  client: Queryable,
  input: { appId: AppId; revokedAt: Date; teamId: TeamId },
): Promise<{ removedRoleBindingCount: number; revokedInvitationCount: number }> {
  const holders = await client.query<{ principal_id: string }>(
    `
      SELECT DISTINCT principal_id FROM role_binding
      WHERE scope_type = 'app'
        AND scope_id = $1
    `,
    [input.appId],
  );
  // The app row is locked FOR UPDATE, so no new binding on it can appear
  // between this read and the delete below.
  await lockMemberships(client, {
    teamId: input.teamId,
    userIds: holders.rows.map((row) => row.principal_id as UserId),
  });
  const removed = await client.query<{ principal_id: string }>(
    `
      DELETE FROM role_binding
      WHERE scope_type = 'app'
        AND scope_id = $1
      RETURNING principal_id
    `,
    [input.appId],
  );
  for (const userId of new Set(removed.rows.map((row) => row.principal_id))) {
    await removeMembershipIfNoBindings(client, {
      teamId: input.teamId,
      userId: userId as UserId,
    });
  }

  const revoked = await client.query<{ id: string }>(
    `
      UPDATE team_invitation
      SET status = 'revoked',
          revoked_at = $2
      WHERE app_id = $1
        AND status = 'pending'
      RETURNING id
    `,
    [input.appId, input.revokedAt],
  );

  return {
    removedRoleBindingCount: removed.rows.length,
    revokedInvitationCount: revoked.rows.length,
  };
}
