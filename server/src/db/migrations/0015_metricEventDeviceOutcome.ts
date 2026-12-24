import type { SqlMigration } from "./index";

/**
 * Index outcomes by device so superseding a failure does not scan every other device on a
 * failing release.
 */
export const metricEventDeviceOutcomeMigration: SqlMigration = {
  name: "0015_metric_event_device_outcome",
  sql: `
    CREATE INDEX idx_metric_event_device_outcome
      ON metric_event (deployment_id, device_id, target_package_hash, event_name)
      WHERE event_name IN ('Failed', 'Success')
        AND target_package_hash IS NOT NULL;
  `,
};
