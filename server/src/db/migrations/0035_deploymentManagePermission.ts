import type { SqlMigration } from "./index";

/**
 * Default existing deployments to protected, including writes by older servers during
 * rolling upgrades.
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
