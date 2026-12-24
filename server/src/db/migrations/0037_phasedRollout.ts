import type { SqlMigration } from "./index";

export const phasedRolloutMigration: SqlMigration = {
  name: "0037_phased_rollout",
  sql: `
    ALTER TABLE deployment ADD COLUMN phased_rollout JSONB NOT NULL DEFAULT '{"enabled":false}';
    ALTER TABLE release
      ADD COLUMN phased_rollout JSONB NOT NULL DEFAULT '{}',
      ADD COLUMN phased_rollout_step_at TIMESTAMPTZ;
    ALTER TABLE release_job ADD COLUMN automation JSONB;
  `,
};
