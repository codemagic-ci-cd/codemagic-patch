import type { Pool, PoolClient } from "pg";

import { canonicalizeEmail, canonicalizeEmails } from "../app/email";
import type { DatabasePool } from "../db";
import { withTransaction } from "../db";
import type {
  AppId,
  MembershipId,
  RoleBindingId,
  RoleDefinition,
  RoleDefinitionId,
  TeamId,
  TeamInvitationId,
  TeamInvitationStatus,
  UserAccount,
  UserId,
} from "../domain";
import {
  bindingScope,
  getTeamRoleBindingByUnique,
  holdMembership,
  insertRoleBindingIfMissing,
  lockAppInTeam,
  toIamRoleBinding,
  type IamRoleBinding,
} from "./iamRepository";
import {
  mapRoleDefinitionRow,
  mapTeamInvitationWithRoleRow,
  mapUserAccountRow,
  type RoleDefinitionRow,
  type TeamInvitationWithRole,
  type TeamInvitationWithRoleRow,
  type UserAccountRow,
} from "./rowMappers";
import { isAppScopedRole } from "../app/appScope";
import { isHonoredInTeam } from "../app/serviceAccount";

export type TeamInvitationStatusFilter = TeamInvitationStatus | "all";

// An invitation targets EITHER a verified email or an immutable GitHub OAuth
// identity (handle resolved to `subject` at invite time). Mirrors the
// email|userId selector pattern used for role bindings.
export type TeamInvitationTarget =
  | {
      type: "email";
      email: string;
    }
  | {
      type: "oauth";
      handle: string;
      provider: string;
      subject: string;
    };

export interface CreateTeamInvitationInput {
  /** Grant the role on this app of the team only; null grants it team-wide. */
  appId: AppId | null;
  createdAt: Date;
  createdBy: UserId | null;
  expiresAt: Date;
  id: TeamInvitationId;
  membershipId: MembershipId;
  roleBindingId: RoleBindingId;
  roleId: RoleDefinitionId;
  target: TeamInvitationTarget;
  teamId: TeamId;
}

export type CreateTeamInvitationResult =
  | {
      outcome: "created" | "already_exists";
      invitation: TeamInvitationWithRole;
    }
  | {
      outcome: "conflict";
      reason: "pending_invitation_role_mismatch";
      invitation: TeamInvitationWithRole;
    }
  | {
      outcome: "accepted_existing_user";
      invitation: TeamInvitationWithRole;
      membershipCreated: boolean;
      roleBinding: IamRoleBinding;
      roleBindingCreated: boolean;
    }
  | {
      outcome: "already_granted";
      invitation: null;
      roleBinding: IamRoleBinding;
    }
  | {
      outcome: "not_found";
      reason: "app_not_found" | "role_not_found" | "team_not_found";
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

export interface ListTeamInvitationsInput {
  now: Date;
  status: TeamInvitationStatusFilter;
  teamId: TeamId;
}

export type ListTeamInvitationsResult =
  | {
      outcome: "found";
      invitations: TeamInvitationWithRole[];
    }
  | {
      outcome: "not_found";
      reason: "team_not_found";
    };

export interface ResolveTeamInvitationInput {
  invitationId: TeamInvitationId;
  now: Date;
}

export type ResolveTeamInvitationResult =
  | {
      outcome: "found";
      invitation: TeamInvitationWithRole;
    }
  | {
      outcome: "not_found";
      reason: "invitation_not_found";
    };

export interface RevokeTeamInvitationInput {
  invitationId: TeamInvitationId;
  revokedAt: Date;
  revokedBy: UserId;
}

export type RevokeTeamInvitationResult =
  | {
      outcome: "revoked";
      invitation: TeamInvitationWithRole;
    }
  | {
      outcome: "conflict";
      reason: "invitation_not_pending";
      invitation: TeamInvitationWithRole;
    }
  | {
      outcome: "not_found";
      reason: "invitation_not_found";
    };

export interface AcceptPendingTeamInvitationsForUserInput {
  acceptedAt: Date;
  membershipId: () => MembershipId;
  // The signing-in user's OAuth identity — matches handle-based invitations.
  // Always present for OAuth sign-in (the only path that accepts invitations).
  oauthProvider: string;
  oauthSubject: string;
  roleBindingId: () => RoleBindingId;
  userEmail: string;
  userId: UserId;
  // Emails the provider verified at this sign-in; matched in addition to the
  // stored account email (`userEmail`).
  verifiedEmails: readonly string[];
}

export interface AcceptedTeamInvitationGrant {
  invitation: TeamInvitationWithRole;
  membershipCreated: boolean;
  roleBinding: IamRoleBinding;
  roleBindingCreated: boolean;
}

export interface SkippedTeamInvitation {
  invitation: TeamInvitationWithRole["invitation"];
  /** `app_not_found`: the app was deleted or moved to another team. */
  reason:
    | "app_not_found"
    | "role_not_supported"
    | "team_disabled"
    | "team_not_found";
}

export interface AcceptPendingTeamInvitationsForUserResult {
  accepted: AcceptedTeamInvitationGrant[];
  expired: TeamInvitationWithRole[];
  skipped: SkippedTeamInvitation[];
}

export interface IamInvitationRepository {
  acceptPendingTeamInvitationsForUser(
    input: AcceptPendingTeamInvitationsForUserInput,
  ): Promise<AcceptPendingTeamInvitationsForUserResult>;
  createTeamInvitation(
    input: CreateTeamInvitationInput,
  ): Promise<CreateTeamInvitationResult>;
  listTeamInvitations(
    input: ListTeamInvitationsInput,
  ): Promise<ListTeamInvitationsResult>;
  resolveTeamInvitation(
    input: ResolveTeamInvitationInput,
  ): Promise<ResolveTeamInvitationResult>;
  revokeTeamInvitation(
    input: RevokeTeamInvitationInput,
  ): Promise<RevokeTeamInvitationResult>;
}

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

interface TeamRow {
  id: string;
  status: "active" | "disabled";
}

export function createPostgresIamInvitationRepository(
  pool: DatabasePool | Pool,
): IamInvitationRepository {
  return {
    async acceptPendingTeamInvitationsForUser(input) {
      return withTransaction(pool, async (client) => {
        const match: UserInvitationMatch = {
          emails: canonicalizeEmails([
            input.userEmail,
            ...input.verifiedEmails,
          ]),
          oauthProvider: input.oauthProvider,
          oauthSubject: input.oauthSubject,
        };
        // One fixed set of invitations for the whole acceptance: their apps
        // are share-locked first, then only these rows are expired or
        // accepted. An invitation that arrives later waits for the next
        // sign-in instead of being locked without its app.
        const candidates = await getPendingInvitationCandidatesForUser(
          client,
          match,
        );
        await lockAppsOfInvitations(client, candidates);
        const candidateIds = candidates.map((candidate) => candidate.id);
        const expired = await markExpiredPendingForUser(client, {
          ids: candidateIds,
          now: input.acceptedAt,
        });
        const pending = await getPendingInvitationsByIdForUpdate(
          client,
          candidateIds,
        );
        const accepted: AcceptedTeamInvitationGrant[] = [];
        const skipped: SkippedTeamInvitation[] = [];

        for (const invitation of pending) {
          const team = await getTeam(client, invitation.invitation.teamId);
          if (!team) {
            skipped.push({
              invitation: invitation.invitation,
              reason: "team_not_found",
            });
            continue;
          }

          if (team.status === "disabled") {
            skipped.push({
              invitation: invitation.invitation,
              reason: "team_disabled",
            });
            continue;
          }

          const role = await getRoleDefinition(
            client,
            invitation.invitation.roleDefinitionId,
          );
          if (!isSupportedSystemRole(role)) {
            skipped.push({
              invitation: invitation.invitation,
              reason: "role_not_supported",
            });
            continue;
          }

          const { appId, teamId } = invitation.invitation;
          if (appId !== null && !(await lockAppInTeam(client, appId, teamId))) {
            skipped.push({
              invitation: invitation.invitation,
              reason: "app_not_found",
            });
            continue;
          }

          const grant = await grantAcceptedInvitationRole(client, {
            appId,
            createdAt: input.acceptedAt,
            createdBy: invitation.invitation.createdBy,
            membershipId: input.membershipId,
            roleBindingId: input.roleBindingId,
            roleId: invitation.invitation.roleDefinitionId,
            teamId: invitation.invitation.teamId,
            userId: input.userId,
          });
          const acceptedInvitation = await markInvitationAccepted(client, {
            acceptedAt: input.acceptedAt,
            acceptedBy: input.userId,
            invitationId: invitation.invitation.id,
            roleBindingId: grant.roleBinding.id,
          });

          accepted.push({
            invitation: requireValue(acceptedInvitation, "team_invitation"),
            membershipCreated: grant.membershipCreated,
            roleBinding: grant.roleBinding,
            roleBindingCreated: grant.roleBindingCreated,
          });
        }

        return {
          accepted,
          expired,
          skipped,
        };
      });
    },

    async createTeamInvitation(input) {
      return withTransaction(pool, (client) =>
        createTeamInvitationInTransaction(client, input),
      );
    },

    async listTeamInvitations(input) {
      return withTransaction(pool, async (client) => {
        const team = await getTeam(client, input.teamId);
        if (!team) {
          return {
            outcome: "not_found",
            reason: "team_not_found",
          };
        }

        await markExpiredPendingForTeam(client, {
          now: input.now,
          teamId: input.teamId,
        });

        return {
          invitations: await listInvitationsForTeam(client, input),
          outcome: "found",
        };
      });
    },

    async resolveTeamInvitation(input) {
      return withTransaction(pool, async (client) => {
        const invitation = await getInvitationByIdForUpdate(
          client,
          input.invitationId,
        );

        if (!invitation) {
          return {
            outcome: "not_found",
            reason: "invitation_not_found",
          };
        }

        if (
          invitation.invitation.status === "pending" &&
          invitation.invitation.expiresAt <= input.now
        ) {
          const expired = await markInvitationExpired(client, input.invitationId);
          return {
            invitation: requireValue(expired, "team_invitation"),
            outcome: "found",
          };
        }

        return {
          invitation,
          outcome: "found",
        };
      });
    },

    async revokeTeamInvitation(input) {
      return withTransaction(pool, async (client) => {
        const invitation = await getInvitationByIdForUpdate(
          client,
          input.invitationId,
        );

        if (!invitation) {
          return {
            outcome: "not_found",
            reason: "invitation_not_found",
          };
        }

        if (
          invitation.invitation.status === "pending" &&
          invitation.invitation.expiresAt <= input.revokedAt
        ) {
          const expired = await markInvitationExpired(
            client,
            input.invitationId,
          );
          return {
            invitation: requireValue(expired, "team_invitation"),
            outcome: "conflict",
            reason: "invitation_not_pending",
          };
        }

        if (invitation.invitation.status !== "pending") {
          return {
            invitation,
            outcome: "conflict",
            reason: "invitation_not_pending",
          };
        }

        const revoked = await markInvitationRevoked(client, input);
        return {
          invitation: requireValue(revoked, "team_invitation"),
          outcome: "revoked",
        };
      });
    },
  };
}

export async function createTeamInvitationInTransaction(
  client: PoolClient,
  input: CreateTeamInvitationInput,
): Promise<CreateTeamInvitationResult> {
  const target = normalizeTarget(input.target);

  const team = await getTeam(client, input.teamId);
  if (!team) {
    return {
      outcome: "not_found",
      reason: "team_not_found",
    };
  }

  if (team.status === "disabled") {
    return {
      outcome: "account_disabled",
      reason: "team_disabled",
    };
  }

  const role = await getRoleDefinition(client, input.roleId);
  if (!role) {
    return {
      outcome: "not_found",
      reason: "role_not_found",
    };
  }

  if (!isSupportedSystemRole(role)) {
    return {
      outcome: "role_not_supported",
    };
  }

  if (input.appId !== null) {
    if (!(await lockAppInTeam(client, input.appId, input.teamId))) {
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
  }

  // After the app lock: an app's invitations are written only under it (see
  // lockAppsOfInvitations). Only this scope's invitation is expired, so no
  // other app's invitation is touched without its app.
  await markExpiredPendingByTeamTarget(client, {
    appId: input.appId,
    now: input.createdAt,
    target,
    teamId: input.teamId,
  });

  const pending = await getPendingInvitationForTeamTargetForUpdate(
    client,
    {
      appId: input.appId,
      target,
      teamId: input.teamId,
    },
  );
  if (pending) {
    if (pending.invitation.roleDefinitionId === input.roleId) {
      return {
        invitation: pending,
        outcome: "already_exists",
      };
    }

    return {
      invitation: pending,
      outcome: "conflict",
      reason: "pending_invitation_role_mismatch",
    };
  }

  const user = await getUserForTarget(client, target);
  if (user?.status === "disabled") {
    return {
      outcome: "account_disabled",
      reason: "user_disabled",
    };
  }

  // Refused for the admin's sake: the binding would grant nothing.
  if (user && !isHonoredInTeam(user, input.teamId)) {
    return {
      outcome: "service_account_other_team",
    };
  }

  const scope = bindingScope(input);

  if (user) {
    const existingRoleBinding = await getTeamRoleBindingByUnique(client, {
      ...scope,
      roleId: input.roleId,
      userId: user.id,
    });
    if (existingRoleBinding) {
      return {
        invitation: null,
        outcome: "already_granted",
        roleBinding: toIamRoleBinding(existingRoleBinding),
      };
    }

    const membershipCreated = await holdMembership(client, {
      createdAt: input.createdAt,
      id: input.membershipId,
      teamId: input.teamId,
      userId: user.id,
    });
    const roleBindingCreated = await insertRoleBindingIfMissing(client, {
      ...scope,
      bindingId: input.roleBindingId,
      createdAt: input.createdAt,
      createdBy: input.createdBy,
      roleId: input.roleId,
      userId: user.id,
    });
    const roleBinding = requireValue(
      await getTeamRoleBindingByUnique(client, {
        ...scope,
        roleId: input.roleId,
        userId: user.id,
      }),
      "role_binding",
    );
    const iamRoleBinding = toIamRoleBinding(roleBinding);
    const invitation = await insertAcceptedInvitation(client, {
      acceptedAt: input.createdAt,
      appId: input.appId,
      acceptedBy: user.id,
      createdAt: input.createdAt,
      createdBy: input.createdBy,
      expiresAt: input.expiresAt,
      id: input.id,
      roleBindingId: iamRoleBinding.id,
      roleId: input.roleId,
      target,
      teamId: input.teamId,
    });

    return {
      invitation,
      membershipCreated,
      outcome: "accepted_existing_user",
      roleBinding: iamRoleBinding,
      roleBindingCreated,
    };
  }

  return {
    invitation: await insertPendingInvitation(client, {
      appId: input.appId,
      createdAt: input.createdAt,
      createdBy: input.createdBy,
      expiresAt: input.expiresAt,
      id: input.id,
      roleId: input.roleId,
      target,
      teamId: input.teamId,
    }),
    outcome: "created",
  };
}

// Email is canonicalized; the OAuth target is already an immutable id pair.
function normalizeTarget(target: TeamInvitationTarget): TeamInvitationTarget {
  if (target.type === "email") {
    return { email: canonicalizeEmail(target.email), type: "email" };
  }

  return target;
}

interface TargetColumns {
  email: string | null;
  githubHandle: string | null;
  oauthProvider: string | null;
  oauthSubject: string | null;
}

function targetColumns(target: TeamInvitationTarget): TargetColumns {
  if (target.type === "email") {
    return {
      email: target.email,
      githubHandle: null,
      oauthProvider: null,
      oauthSubject: null,
    };
  }

  return {
    email: null,
    githubHandle: target.handle,
    oauthProvider: target.provider,
    oauthSubject: target.subject,
  };
}

// The signing-in user's identity, used to find every pending invitation they
// satisfy — by email or by OAuth identity (handle-based invitations).
interface UserInvitationMatch {
  emails: readonly string[];
  oauthProvider: string;
  oauthSubject: string;
}

async function getTeam(pool: Queryable, teamId: TeamId): Promise<TeamRow | null> {
  const result = await pool.query<TeamRow>(
    "SELECT id, status FROM team WHERE id = $1",
    [teamId],
  );

  return result.rows[0] ?? null;
}

async function getUserByEmail(
  pool: Queryable,
  email: string,
): Promise<UserAccount | null> {
  const result = await pool.query<UserAccountRow>(
    "SELECT * FROM user_account WHERE email = $1",
    [email],
  );

  return result.rows[0] ? mapUserAccountRow(result.rows[0]) : null;
}

async function getUserByOAuthIdentity(
  pool: Queryable,
  provider: string,
  subject: string,
): Promise<UserAccount | null> {
  const result = await pool.query<UserAccountRow>(
    `
      SELECT *
      FROM user_account
      WHERE oauth_provider = $1
        AND oauth_subject = $2
    `,
    [provider, subject],
  );

  return result.rows[0] ? mapUserAccountRow(result.rows[0]) : null;
}

// Finds an already-registered account for the invitation target: by email, or
// by the GitHub identity the handle resolved to. When found, the invite grants
// the role immediately instead of leaving a pending row.
async function getUserForTarget(
  pool: Queryable,
  target: TeamInvitationTarget,
): Promise<UserAccount | null> {
  if (target.type === "email") {
    return getUserByEmail(pool, target.email);
  }

  return getUserByOAuthIdentity(pool, target.provider, target.subject);
}

interface InvitationCandidate {
  appId: string | null;
  id: string;
}

/** The user's pending invitations as of now, read without locking them. */
async function getPendingInvitationCandidatesForUser(
  pool: Queryable,
  match: UserInvitationMatch,
): Promise<InvitationCandidate[]> {
  const result = await pool.query<{ app_id: string | null; id: string }>(
    `
      SELECT id, app_id
      FROM team_invitation
      WHERE status = 'pending'
        AND (
          email = ANY($1::text[])
          OR (oauth_provider = $2 AND oauth_subject = $3)
        )
    `,
    [match.emails, match.oauthProvider, match.oauthSubject],
  );

  return result.rows.map((row) => ({ appId: row.app_id, id: row.id }));
}

/**
 * Share-locks, in id order, the apps a set of invitations name, before any of
 * those invitation rows is locked. Moving or deleting an app locks the app
 * and then its invitations, so every path that locks both an app and an app
 * invitation takes the app first; the two then never wait on each other.
 * Paths that write a single invitation and take no app lock afterwards
 * (resolve, revoke, the role-binding SET NULL) cannot close a wait cycle and
 * skip it.
 */
async function lockAppsOfInvitations(
  pool: Queryable,
  invitations: readonly InvitationCandidate[],
): Promise<void> {
  const appIds = [
    ...new Set(
      invitations
        .map((invitation) => invitation.appId)
        .filter((appId): appId is string => appId !== null),
    ),
  ];
  if (appIds.length === 0) {
    return;
  }

  await pool.query(
    "SELECT id FROM app WHERE id = ANY($1::text[]) ORDER BY id FOR SHARE",
    [appIds],
  );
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

function isSupportedSystemRole(role: RoleDefinition | null): role is RoleDefinition {
  return role !== null && role.isSystem && role.teamId === null;
}

async function getPendingInvitationForTeamTargetForUpdate(
  pool: Queryable,
  input: {
    appId: AppId | null;
    target: TeamInvitationTarget;
    teamId: TeamId;
  },
): Promise<TeamInvitationWithRole | null> {
  // One pending invitation per target and scope: the team, or one app.
  const columns = targetColumns(input.target);
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      SELECT
        ti.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM team_invitation ti
      JOIN role_definition rd ON rd.id = ti.role_definition_id
      LEFT JOIN app ON app.id = ti.app_id
      WHERE ti.team_id = $1
        AND ti.status = 'pending'
        AND ti.app_id IS NOT DISTINCT FROM $5
        AND (
          ($2::text IS NOT NULL AND ti.email = $2)
          OR (
            $3::text IS NOT NULL
            AND ti.oauth_provider = $3
            AND ti.oauth_subject = $4
          )
        )
      FOR UPDATE OF ti
    `,
    [
      input.teamId,
      columns.email,
      columns.oauthProvider,
      columns.oauthSubject,
      input.appId,
    ],
  );

  return result.rows[0] ? mapTeamInvitationWithRoleRow(result.rows[0]) : null;
}

// Matches every pending invitation the signing-in user satisfies — by email or
// by GitHub identity — so handle- and email-based invites accept together.
async function getPendingInvitationsByIdForUpdate(
  pool: Queryable,
  ids: readonly string[],
): Promise<TeamInvitationWithRole[]> {
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      SELECT
        ti.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM team_invitation ti
      JOIN role_definition rd ON rd.id = ti.role_definition_id
      LEFT JOIN app ON app.id = ti.app_id
      WHERE ti.status = 'pending'
        AND ti.id = ANY($1::text[])
      ORDER BY ti.created_at ASC, ti.id ASC
      FOR UPDATE OF ti
    `,
    [ids],
  );

  return result.rows.map(mapTeamInvitationWithRoleRow);
}

async function getInvitationByIdForUpdate(
  pool: Queryable,
  invitationId: TeamInvitationId,
): Promise<TeamInvitationWithRole | null> {
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      SELECT
        ti.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM team_invitation ti
      JOIN role_definition rd ON rd.id = ti.role_definition_id
      LEFT JOIN app ON app.id = ti.app_id
      WHERE ti.id = $1
      FOR UPDATE OF ti
    `,
    [invitationId],
  );

  return result.rows[0] ? mapTeamInvitationWithRoleRow(result.rows[0]) : null;
}

async function insertPendingInvitation(
  pool: Queryable,
  input: {
    appId: AppId | null;
    createdAt: Date;
    createdBy: UserId | null;
    expiresAt: Date;
    id: TeamInvitationId;
    roleId: RoleDefinitionId;
    target: TeamInvitationTarget;
    teamId: TeamId;
  },
): Promise<TeamInvitationWithRole> {
  const columns = targetColumns(input.target);
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      WITH inserted AS (
        INSERT INTO team_invitation (
          id,
          team_id,
          email,
          github_handle,
          oauth_provider,
          oauth_subject,
          role_definition_id,
          status,
          created_by,
          created_at,
          expires_at,
          app_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11)
        RETURNING *
      )
      SELECT
        inserted.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM inserted
      JOIN role_definition rd ON rd.id = inserted.role_definition_id
      LEFT JOIN app ON app.id = inserted.app_id
    `,
    [
      input.id,
      input.teamId,
      columns.email,
      columns.githubHandle,
      columns.oauthProvider,
      columns.oauthSubject,
      input.roleId,
      input.createdBy,
      input.createdAt,
      input.expiresAt,
      input.appId,
    ],
  );

  return mapTeamInvitationWithRoleRow(
    requireValue(result.rows[0] ?? null, "team_invitation"),
  );
}

async function insertAcceptedInvitation(
  pool: Queryable,
  input: {
    acceptedAt: Date;
    acceptedBy: UserId;
    appId: AppId | null;
    createdAt: Date;
    createdBy: UserId | null;
    expiresAt: Date;
    id: TeamInvitationId;
    roleBindingId: RoleBindingId;
    roleId: RoleDefinitionId;
    target: TeamInvitationTarget;
    teamId: TeamId;
  },
): Promise<TeamInvitationWithRole> {
  const columns = targetColumns(input.target);
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      WITH inserted AS (
        INSERT INTO team_invitation (
          id,
          team_id,
          email,
          github_handle,
          oauth_provider,
          oauth_subject,
          role_definition_id,
          status,
          created_by,
          created_at,
          expires_at,
          accepted_by,
          accepted_at,
          role_binding_id,
          app_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9, $10, $11, $12, $13, $14)
        RETURNING *
      )
      SELECT
        inserted.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM inserted
      JOIN role_definition rd ON rd.id = inserted.role_definition_id
      LEFT JOIN app ON app.id = inserted.app_id
    `,
    [
      input.id,
      input.teamId,
      columns.email,
      columns.githubHandle,
      columns.oauthProvider,
      columns.oauthSubject,
      input.roleId,
      input.createdBy,
      input.createdAt,
      input.expiresAt,
      input.acceptedBy,
      input.acceptedAt,
      input.roleBindingId,
      input.appId,
    ],
  );

  return mapTeamInvitationWithRoleRow(
    requireValue(result.rows[0] ?? null, "team_invitation"),
  );
}

async function listInvitationsForTeam(
  pool: Queryable,
  input: ListTeamInvitationsInput,
): Promise<TeamInvitationWithRole[]> {
  const values: unknown[] = [input.teamId];
  const statusPredicate =
    input.status === "all" ? "" : "AND ti.status = $2";
  if (input.status !== "all") {
    values.push(input.status);
  }

  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      SELECT
        ti.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM team_invitation ti
      JOIN role_definition rd ON rd.id = ti.role_definition_id
      LEFT JOIN app ON app.id = ti.app_id
      WHERE ti.team_id = $1
        ${statusPredicate}
      ORDER BY ti.created_at ASC, ti.id ASC
    `,
    values,
  );

  return result.rows.map(mapTeamInvitationWithRoleRow);
}

async function markExpiredPendingByTeamTarget(
  pool: Queryable,
  input: {
    appId: AppId | null;
    now: Date;
    target: TeamInvitationTarget;
    teamId: TeamId;
  },
): Promise<void> {
  const columns = targetColumns(input.target);
  await pool.query(
    `
      UPDATE team_invitation
      SET status = 'expired'
      WHERE team_id = $1
        AND status = 'pending'
        AND expires_at <= $2
        AND app_id IS NOT DISTINCT FROM $6
        AND (
          ($3::text IS NOT NULL AND email = $3)
          OR (
            $4::text IS NOT NULL
            AND oauth_provider = $4
            AND oauth_subject = $5
          )
        )
    `,
    [
      input.teamId,
      input.now,
      columns.email,
      columns.oauthProvider,
      columns.oauthSubject,
      input.appId,
    ],
  );
}

async function markExpiredPendingForTeam(
  pool: Queryable,
  input: {
    now: Date;
    teamId: TeamId;
  },
): Promise<void> {
  // The lapsed invitations as of now, their apps locked first (see
  // lockAppsOfInvitations); a row that lapses meanwhile waits for the next read.
  const lapsed = await pool.query<{ app_id: string | null; id: string }>(
    `
      SELECT id, app_id
      FROM team_invitation
      WHERE team_id = $1
        AND status = 'pending'
        AND expires_at <= $2
    `,
    [input.teamId, input.now],
  );
  if (lapsed.rows.length === 0) {
    return;
  }

  await lockAppsOfInvitations(
    pool,
    lapsed.rows.map((row) => ({ appId: row.app_id, id: row.id })),
  );
  await pool.query(
    `
      UPDATE team_invitation
      SET status = 'expired'
      WHERE id = ANY($1::text[])
        AND status = 'pending'
    `,
    [lapsed.rows.map((row) => row.id)],
  );
}

async function markExpiredPendingForUser(
  pool: Queryable,
  input: {
    ids: readonly string[];
    now: Date;
  },
): Promise<TeamInvitationWithRole[]> {
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      WITH expired AS (
        UPDATE team_invitation
        SET status = 'expired'
        WHERE status = 'pending'
          AND expires_at <= $2
          AND id = ANY($1::text[])
        RETURNING *
      )
      SELECT
        expired.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM expired
      JOIN role_definition rd ON rd.id = expired.role_definition_id
      LEFT JOIN app ON app.id = expired.app_id
      ORDER BY expired.created_at ASC, expired.id ASC
    `,
    [input.ids, input.now],
  );

  return result.rows.map(mapTeamInvitationWithRoleRow);
}

async function markInvitationExpired(
  pool: Queryable,
  invitationId: TeamInvitationId,
): Promise<TeamInvitationWithRole | null> {
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      WITH expired AS (
        UPDATE team_invitation
        SET status = 'expired'
        WHERE id = $1
          AND status = 'pending'
        RETURNING *
      )
      SELECT
        expired.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM expired
      JOIN role_definition rd ON rd.id = expired.role_definition_id
      LEFT JOIN app ON app.id = expired.app_id
    `,
    [invitationId],
  );

  return result.rows[0] ? mapTeamInvitationWithRoleRow(result.rows[0]) : null;
}

async function markInvitationRevoked(
  pool: Queryable,
  input: RevokeTeamInvitationInput,
): Promise<TeamInvitationWithRole | null> {
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      WITH revoked AS (
        UPDATE team_invitation
        SET
          status = 'revoked',
          revoked_by = $2,
          revoked_at = $3
        WHERE id = $1
          AND status = 'pending'
        RETURNING *
      )
      SELECT
        revoked.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM revoked
      JOIN role_definition rd ON rd.id = revoked.role_definition_id
      LEFT JOIN app ON app.id = revoked.app_id
    `,
    [input.invitationId, input.revokedBy, input.revokedAt],
  );

  return result.rows[0] ? mapTeamInvitationWithRoleRow(result.rows[0]) : null;
}

async function markInvitationAccepted(
  pool: Queryable,
  input: {
    acceptedAt: Date;
    acceptedBy: UserId;
    invitationId: TeamInvitationId;
    roleBindingId: RoleBindingId;
  },
): Promise<TeamInvitationWithRole | null> {
  const result = await pool.query<TeamInvitationWithRoleRow>(
    `
      WITH accepted AS (
        UPDATE team_invitation
        SET
          status = 'accepted',
          accepted_by = $2,
          accepted_at = $3,
          role_binding_id = $4
        WHERE id = $1
          AND status = 'pending'
        RETURNING *
      )
      SELECT
        accepted.*,
        rd.key AS role_key,
        rd.display_name AS role_display_name,
        app.name AS app_name
      FROM accepted
      JOIN role_definition rd ON rd.id = accepted.role_definition_id
      LEFT JOIN app ON app.id = accepted.app_id
    `,
    [
      input.invitationId,
      input.acceptedBy,
      input.acceptedAt,
      input.roleBindingId,
    ],
  );

  return result.rows[0] ? mapTeamInvitationWithRoleRow(result.rows[0]) : null;
}

async function grantAcceptedInvitationRole(
  pool: Queryable,
  input: {
    appId: AppId | null;
    createdAt: Date;
    createdBy: UserId | null;
    membershipId: () => MembershipId;
    roleBindingId: () => RoleBindingId;
    roleId: RoleDefinitionId;
    teamId: TeamId;
    userId: UserId;
  },
): Promise<{
  membershipCreated: boolean;
  roleBinding: IamRoleBinding;
  roleBindingCreated: boolean;
}> {
  const membershipCreated = await holdMembership(pool, {
    createdAt: input.createdAt,
    id: input.membershipId(),
    teamId: input.teamId,
    userId: input.userId,
  });
  const scope = bindingScope(input);
  const existing = await getTeamRoleBindingByUnique(pool, {
    ...scope,
    roleId: input.roleId,
    userId: input.userId,
  });

  if (existing) {
    return {
      membershipCreated,
      roleBinding: toIamRoleBinding(existing),
      roleBindingCreated: false,
    };
  }

  const roleBindingId = input.roleBindingId();
  const roleBindingCreated = await insertRoleBindingIfMissing(pool, {
    ...scope,
    bindingId: roleBindingId,
    createdAt: input.createdAt,
    createdBy: input.createdBy,
    roleId: input.roleId,
    userId: input.userId,
  });
  const roleBinding = requireValue(
    await getTeamRoleBindingByUnique(pool, {
      ...scope,
      roleId: input.roleId,
      userId: input.userId,
    }),
    "role_binding",
  );

  return {
    membershipCreated,
    roleBinding: toIamRoleBinding(roleBinding),
    roleBindingCreated,
  };
}

function requireValue<T>(value: T | null, name: string): T {
  if (!value) {
    throw new Error(`expected ${name} row to be returned`);
  }

  return value;
}
