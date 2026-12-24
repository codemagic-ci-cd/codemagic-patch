import type { SqlMigration } from "./index";

/**
 * Existing rows keep NULL, which marks their day as not judgeable until its next refresh.
 * Refilling them here would pair raw events as they are now with Applied counts of an
 * earlier refresh, and so overstate the crash-rollback rate.
 */
export const metricFailureBinaryVersionMigration: SqlMigration = {
  name: "0038_metric_failure_binary_version",
  sql: `
    ALTER TABLE metric_failure_provisional_daily_count ADD COLUMN binary_version TEXT;
  `,
};
