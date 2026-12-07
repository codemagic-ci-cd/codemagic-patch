import type { SqlMigration } from "./index";

/**
 * Per-deployment release guardrails: whether direct uploads are refused in
 * favor of promotion (require_promotion) and whether create/promote requires
 * a team service account (require_service_account). Defaults preserve open
 * pre-gate behavior.
 */
export const deploymentReleaseGatesMigration: SqlMigration = {
  name: "0034_deployment_release_gates",
  sql: `
    ALTER TABLE deployment
      ADD COLUMN require_promotion BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN require_service_account BOOLEAN NOT NULL DEFAULT false;
  `,
};