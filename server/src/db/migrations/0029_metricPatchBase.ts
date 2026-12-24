import type { SqlMigration } from "./index";

/**
 * Older folded patches were all based on releases, so a missing source on those rows means
 * release.
 */
export const metricPatchBaseMigration: SqlMigration = {
  name: "0029_metric_patch_base",
  sql: `
    -- The provisional table first: a wait behind its refresh then holds no
    -- lock on metric_event_daily_count, which every metric read uses.
    ALTER TABLE metric_event_provisional_daily_count
      ADD COLUMN patch_base TEXT;
    ALTER TABLE metric_event_daily_count
      ADD COLUMN patch_base TEXT;
  `,
};
