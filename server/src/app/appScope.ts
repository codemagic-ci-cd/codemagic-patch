import type { ControlPlaneAction, RoleDefinitionId } from "../domain";

/**
 * App-scoped grants apply only to that app and its resources. Team actions require a team
 * binding.
 */

/** The actions an app binding grants on its app, sorted. */
export type AppScopedAction = Extract<
  ControlPlaneAction,
  "app.read" | "release.deploy" | "release.view"
>;

export const APP_SCOPED_ACTIONS: readonly AppScopedAction[] = [
  "app.read",
  "release.deploy",
  "release.view",
];

/**
 * What an app binding counts for in `authorize`: its app-scoped actions, and
 * `team.read`, so a member granted only apps still sees the team those apps
 * belong to (never its members, settings or other apps).
 */
export const APP_BINDING_ACTIONS: readonly ControlPlaneAction[] = [
  ...APP_SCOPED_ACTIONS,
  "team.read",
];

/** The system roles that can be granted on one app (as in Codemagic). */
export const APP_SCOPED_ROLE_IDS: readonly RoleDefinitionId[] = [
  "role_developer" as RoleDefinitionId,
  "role_viewer" as RoleDefinitionId,
];

export function isAppScopedRole(roleId: string): boolean {
  return (APP_SCOPED_ROLE_IDS as readonly string[]).includes(roleId);
}
