// Effective permissions come from the server and can differ for each team.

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
