// The team-scoped actions the server's authorization names
// (server/src/domain/types.ts `ControlPlaneAction`, without `instance.read`).
// Which of them the caller holds comes from the server
// (`GET /v1/teams/:teamId/access`, rbac/useTeamRole); the dashboard keeps no
// role-to-permission matrix.

export type ControlPlaneAction =
  | "team.read"
  | "app.read"
  | "app.create"
  | "app.manage"
  | "deployment.manage"
  | "release.view"
  | "release.deploy"
  | "iam.manage"
  | "slack.manage"
  | "webhook.manage";
