import type { SqlMigration } from "./index";

/**
 * Provisional daily aggregates of the days not folded yet, recomputed per
 * deployment and day in the background (`refreshProvisionalMetricDays`) so the
 * timeseries does not read every raw row of those days.
 *
 * The data tables mirror `metric_event_daily_count` and
 * `metric_active_device_daily_count` without their foreign keys: a key would
 * make a refresh hold a key-share lock on the deployment row that release
 * creation takes `FOR UPDATE`. Rows a deleted deployment leaves behind are
 * never read and go once their day is folded.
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
