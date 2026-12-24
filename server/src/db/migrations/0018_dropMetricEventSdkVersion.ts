import type { SqlMigration } from "./index";

/** The unused column can be dropped without rewriting the event table. */
export const dropMetricEventSdkVersionMigration: SqlMigration = {
  name: "0018_drop_metric_event_sdk_version",
  sql: `
    ALTER TABLE metric_event
      DROP COLUMN sdk_version;
  `,
};
