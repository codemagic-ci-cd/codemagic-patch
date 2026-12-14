import type { SqlMigration } from "./index";

/**
 * `deployment.manage` lets a developer (typically a CI service account)
 * create deployments and rename or delete unprotected ones. The `true`
 * default backfills existing rows and keeps rows written by a pre-0035 server
 * (during a rolling deploy) protected; the new server always writes the value.
 */
export const deploymentManagePermissionMigration: SqlMigration = {
  name: "0035_deployment_manage_permission",
  sql: `
    INSERT INTO role_permission (role_definition_id, action)
    VALUES
      ('role_developer', 'deployment.manage'),
      ('role_admin', 'deployment.manage'),
      ('role_owner', 'deployment.manage')
    ON CONFLICT (role_definition_id, action) DO NOTHING;

    ALTER TABLE deployment
      ADD COLUMN protected BOOLEAN NOT NULL DEFAULT true;
  `,
};
