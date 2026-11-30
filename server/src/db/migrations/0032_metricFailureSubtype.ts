import type { SqlMigration } from "./index";

/**
 * Adds failure subtype support to both folded and provisional aggregates:
 *
 * 1. Creates `metric_failure_provisional_daily_count` (no FK, matching the
 *    other provisional tables) for unfolded days' failure counts by reason and
 *    subtype. Populated now; its first reader will be CMP-193 auto-disable.
 * 2. Backfills unfolded `Failed` rows for days already recorded in
 *    `metric_provisional_day` so future provisional failure readers do not
 *    misread 0 failures on days refreshed before this migration.
 * 3. Adds `subtype TEXT` to `metric_failure_daily_count` last so the
 *    `ACCESS EXCLUSIVE` lock is not held during the backfill scan.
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
