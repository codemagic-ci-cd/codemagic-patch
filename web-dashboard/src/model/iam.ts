// Wire-shape DTOs derived from server/src/domain/types.ts @ 25b9477
// The IAM endpoints do NOT emit the raw domain entities: they emit the route
// models defined in server/src/app/types.ts (IamRoleRouteModel,
// IamRoleBindingRouteModel, IamInvitationRouteModel) with nested user/role/
// scope objects. These mirror those wire shapes (Date → ISO string).

import type { ControlPlaneAction } from "./permissions";

/** Nested role reference emitted inside role bindings and invitations. */
export interface RoleRef {
  id: string;
  key: string;
  displayName: string;
}

/**
 * The caller's own access to one team (`GET /v1/teams/:teamId/access`).
 * `permissions` are what the server grants on that team, which can come from
 * outside `roles` (an instance admin has full permissions and no team role).
 */
export interface TeamAccess {
  teamId: string;
  roles: RoleRef[];
  permissions: ControlPlaneAction[];
  /**
   * The apps of the team the caller holds an app role on, with what the
   * server grants on each (the app role plus the team-wide grants). Empty
   * when a server predates app-scoped roles.
   */
  apps: AppAccess[];
}

/** The caller's access to one app it holds an app role on. */
export interface AppAccess {
  appId: string;
  appName: string;
  roles: RoleRef[];
  permissions: ControlPlaneAction[];
}

/** The roles the server lets an admin grant on one app. */
export const APP_SCOPED_ROLE_KEYS: readonly string[] = ["viewer", "developer"];

/** The app a binding or invitation is limited to; `null` for the whole team. */
export interface ScopedApp {
  id: string;
  name: string;
}

/** Wire shape of `GET /v1/iam/roles` elements (server `IamRoleRouteModel`). */
export interface RoleDefinition {
  id: string;
  key: string;
  displayName: string;
  isSystem: boolean;
  permissions: ControlPlaneAction[];
}

/**
 * What cannot be done to a listed binding now, as the server judged it:
 * `last_owner` blocks removing the team's only owner and changing its role.
 */
export interface RoleBindingRestriction {
  code: "last_owner";
  blocked: Array<"remove" | "change_role">;
  detail: string;
}

/** Wire shape of `GET /v1/iam/role-bindings` elements (server `IamRoleBindingRouteModel`). */
export interface RoleBinding {
  id: string;
  principalType: "user";
  user: {
    id: string;
    email: string;
    displayName: string | null;
    /** The owning team of a service account (a provisioned account); `null` for a person. */
    ownerTeamId: string | null;
  };
  role: RoleRef;
  scope: {
    type: "team" | "app";
    id: string;
  };
  /** The app of an app binding; `null` for a team-wide binding. */
  app: ScopedApp | null;
  createdAt: string;
  createdBy: string | null;
  /**
   * Only on the member list: what the server blocks on this binding now.
   * `null` blocks nothing; absent means the server did not say.
   */
  restriction?: RoleBindingRestriction | null;
}

export type TeamInvitationStatus =
  | "pending"
  | "accepted"
  | "revoked"
  | "expired";

/** Wire shape of `GET /v1/iam/invitations` elements (server `IamInvitationRouteModel`). */
export interface TeamInvitation {
  id: string;
  teamId: string;
  // Exactly one is set: email for email invites, githubHandle for handle invites.
  email: string | null;
  githubHandle: string | null;
  role: RoleRef;
  /** The app the invitation grants its role on; `null` for the whole team. */
  app: ScopedApp | null;
  status: TeamInvitationStatus;
  createdAt: string;
  expiresAt: string;
  /** Null for a system-created invitation. */
  createdBy: string | null;
  acceptedAt: string | null;
  acceptedBy: string | null;
  roleBindingId: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
}
