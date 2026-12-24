import type { SqlMigration } from "./index";

/**
 * Backfill already refreshed days to avoid false zero counts. Add the folded column last to
 * keep the exclusive lock short.
 */
export const metricFailureSubtypeMigration: SqlMigration = {
  name: "0032_metric_failure_subtype",
  sql: `
    CREATE TABLE metric_failure_provisional_daily_count (
      deployment_id        TEXT NOT NULL,
      day                  DATE NOT NULL,
      target_package_hash  TEXT,
      reason               TEXT NOT NULL,
      subtype              TEXT,
      event_count          INTEGER NOT NULL CHECK (event_count > 0)
    );
    CREATE INDEX idx_metric_failure_provisional_daily_count_day
      ON metric_failure_provisional_daily_count (deployment_id, day);

    INSERT INTO metric_failure_provisional_daily_count (
      deployment_id,
      day,
      target_package_hash,
      reason,
      subtype,
      event_count
    )
    SELECT
      e.deployment_id,
      p.day,
      e.target_package_hash,
      COALESCE(NULLIF(e.attributes ->> 'reason', ''), 'unknown') AS reason,
      CASE
        WHEN jsonb_typeof(e.attributes -> 'failure_subtype') = 'string'
          AND NULLIF(e.attributes ->> 'failure_subtype', '') IS NOT NULL
          AND octet_length(e.attributes ->> 'failure_subtype') <= 64
        THEN e.attributes ->> 'failure_subtype'
      END AS subtype,
      COUNT(*)::integer
    FROM metric_provisional_day p
    JOIN metric_event e
      ON e.deployment_id = p.deployment_id
      AND e.event_name = 'Failed'
      AND e.emitted_at >= (p.day::timestamp AT TIME ZONE 'UTC')
      AND e.emitted_at < ((p.day + 1)::timestamp AT TIME ZONE 'UTC')
    WHERE p.day >= (SELECT folded_before FROM metric_event_fold_state)
    GROUP BY 1, 2, 3, 4, 5;

    ALTER TABLE metric_failure_daily_count
      ADD COLUMN subtype TEXT;
  `,
};
