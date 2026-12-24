import type { SqlMigration } from "./index";

/**
 * Retain historical event names without rewriting rows. The broader check needs no
 * validation scan. Rebuild the outcome index to cover both Success and Applied.
 */
export const metricEventLifecycleNamesMigration: SqlMigration = {
  name: "0016_metric_event_lifecycle_names",
  sql: `
    ALTER TABLE metric_event
      DROP CONSTRAINT metric_event_event_name_check;
    ALTER TABLE metric_event
      ADD CONSTRAINT metric_event_event_name_check
      CHECK (event_name IN ('Downloaded', 'Ready', 'Applied', 'Installed', 'Success', 'Failed', 'Active'))
      NOT VALID;

    DROP INDEX idx_metric_event_device_outcome;
    CREATE INDEX idx_metric_event_device_outcome
      ON metric_event (deployment_id, device_id, target_package_hash, event_name)
      WHERE event_name IN ('Failed', 'Applied', 'Success')
        AND target_package_hash IS NOT NULL;
  `,
};
