import type { SqlMigration } from "./index";

/**
 * A deployment foreign key would make refreshes contend with release creation. Folding
 * removes orphaned provisional rows.
 */
export const metricProvisionalDailyAggregatesMigration: SqlMigration = {
  name: "0024_metric_provisional_daily_aggregates",
  sql: `
    CREATE TABLE metric_event_provisional_daily_count (
      deployment_id        TEXT NOT NULL,
      day                  DATE NOT NULL,
      target_package_hash  TEXT,
      binary_version       TEXT,
      event_name           TEXT NOT NULL
                           CHECK (event_name IN ('Downloaded', 'Ready', 'Applied', 'Failed', 'Active')),
      delivery_type        TEXT,
      event_count          INTEGER NOT NULL CHECK (event_count > 0)
    );
    CREATE INDEX idx_metric_event_provisional_daily_count_day
      ON metric_event_provisional_daily_count (deployment_id, day);

    CREATE TABLE metric_active_device_provisional_daily_count (
      deployment_id        TEXT NOT NULL,
      day                  DATE NOT NULL,
      scope                TEXT NOT NULL CHECK (scope IN ('package', 'deployment')),
      target_package_hash  TEXT,
      version_filter       TEXT NOT NULL CHECK (version_filter IN ('all', 'exact', 'prefix')),
      version_value        TEXT NOT NULL,
      device_count         INTEGER NOT NULL CHECK (device_count > 0)
    );
    CREATE INDEX idx_metric_active_device_provisional_daily_count_day
      ON metric_active_device_provisional_daily_count (deployment_id, version_filter, version_value, day);

    -- One row per refreshed deployment and day, written in the refresh's own
    -- transaction.
    CREATE TABLE metric_provisional_day (
      deployment_id  TEXT NOT NULL,
      day            DATE NOT NULL,
      refreshed_at   TIMESTAMPTZ NOT NULL,
      duration_ms    INTEGER NOT NULL,
      PRIMARY KEY (deployment_id, day)
    );
  `,
};
