import type { PoolClient } from "pg";

import {
  QUERY_TIMEOUT_MS,
  queryWithTimeout,
  withTransaction,
  type DatabasePool,
} from "../db";
import { addUtcDays, foldCutoff, utcDay } from "../domain";
import {
  METRIC_DAY_SOURCE,
  METRIC_DAY_SOURCE_COLUMNS_SQL,
  metricDayAggregationCtes,
} from "./metricDayAggregationSql";

export interface FoldExpiredMetricDaysOptions {
  now: Date;
  /**
   * Called as each day commits. A first run can work through months of
   * backlog, and a run that fails part-way still reports the days it folded.
   */
  onDayFolded?: (result: MetricFoldDayResult) => void;
  /**
   * Checked before each day and again once the watermark lock is granted; a
   * day already started always finishes.
   */
  shouldStop?: () => boolean;
}

export interface MetricFoldDayResult {
  /** 00:00Z of the folded UTC day. */
  day: Date;
  /** Raw rows deleted, keyed by event name after `Installed`/`Success` map to `Ready`/`Applied`. */
  deletedEventCounts: Record<string, number>;
  /** From the watermark lock being granted, so time spent queued is excluded. */
  durationMs: number;
}

/**
 * Keeps the fold's scan to the days not yet folded, reading the watermark on
 * the statement's own snapshot. Metric reads leave it out of their raw
 * predicates (`listDeploymentTimeseries` in `metricsRepository.ts` says why).
 */
const UNFOLDED_METRIC_EVENT_SQL = `emitted_at >= COALESCE(
  (SELECT folded_before::timestamp AT TIME ZONE 'UTC' FROM metric_event_fold_state),
  '-infinity'
)`;

/**
 * Folds every UTC day before the raw retention cutoff into the daily
 * aggregate tables and deletes its raw rows, one transaction per day.
 *
 * Days with no raw rows are skipped rather than walked: a device with a wrong
 * clock can leave an event decades back, and stepping through every day in
 * between would cost one transaction each for nothing.
 */
export async function foldExpiredMetricDays(
  pool: DatabasePool,
  options: FoldExpiredMetricDaysOptions,
): Promise<MetricFoldDayResult[]> {
  const cutoff = foldCutoff(options.now);
  const results: MetricFoldDayResult[] = [];

  while (!options.shouldStop?.()) {
    const result = await withTransaction(pool, (client) =>
      foldNextMetricDay(client, cutoff, options.shouldStop),
    );
    if (result === null) {
      break;
    }

    results.push(result);
    options.onDayFolded?.(result);
  }

  return results;
}

async function foldNextMetricDay(
  client: PoolClient,
  cutoff: Date,
  shouldStop: (() => boolean) | undefined,
): Promise<MetricFoldDayResult | null> {
  // The watermark row lock serializes folds across instances, and against
  // the deployment and app management that rewrites raw rows
  // (`waitForMetricFold`). Ingest never reaches a day being folded, so it
  // does not take it. Every query after it runs on a fresh snapshot, so a
  // fold that waited here sees the days the other one already moved.
  await client.query(
    queryWithTimeout(
      "SELECT 1 FROM metric_event_fold_state FOR UPDATE",
      QUERY_TIMEOUT_MS.fold,
    ),
  );
  // A stop requested while this waited for the lock should not start a day
  // that shutdown then has to wait out.
  if (shouldStop?.()) {
    return null;
  }
  const lockedAt = Date.now();

  // Bounded below by the watermark so the index scan starts past the dead
  // entries every folded day leaves behind until vacuum reclaims them.
  const earliest = await client.query<{ emitted_at: Date | null }>(
    `
      SELECT MIN(emitted_at) AS emitted_at
      FROM metric_event
      WHERE ${UNFOLDED_METRIC_EVENT_SQL}
    `,
  );
  const earliestAt = earliest.rows[0]?.emitted_at ?? null;
  const day = earliestAt === null ? null : utcDay(earliestAt);

  if (day === null || day.getTime() >= cutoff.getTime()) {
    await advanceFoldWatermark(client, cutoff);
    return null;
  }

  const nextDay = addUtcDays(day, 1);
  const deleted = await client.query<{ deleted_count: number; event_name: string }>(
    queryWithTimeout(FOLD_DAY_SQL, QUERY_TIMEOUT_MS.fold, [day, nextDay]),
  );
  await advanceFoldWatermark(client, nextDay);

  return {
    day,
    deletedEventCounts: Object.fromEntries(
      deleted.rows.map((row) => [row.event_name, row.deleted_count]),
    ),
    durationMs: Date.now() - lockedAt,
  };
}

async function advanceFoldWatermark(
  client: PoolClient,
  foldedBefore: Date,
): Promise<void> {
  await client.query(
    `
      UPDATE metric_event_fold_state
      SET folded_before = GREATEST(folded_before, ($1::timestamptz AT TIME ZONE 'UTC')::date),
          updated_at = now()
    `,
    [foldedBefore],
  );
}

/**
 * Moves the raw rows of `[$1, $2)`, one UTC day, into the aggregate tables.
 *
 * One statement, aggregating exactly the rows its DELETE returned, so the
 * rows counted and the rows removed cannot differ. An `Applied` deleting the
 * same day's `Failed` at the same moment (failure supersession) decides only
 * whether that failure is counted, never whether it is counted twice.
 * PostgreSQL runs each data-modifying CTE to completion exactly once even
 * though the final SELECT reads only the deleted rows. What is aggregated and
 * how is in `metricDayAggregationSql.ts`.
 */
const FOLD_DAY_SQL = `
  WITH ${METRIC_DAY_SOURCE} AS (
    DELETE FROM metric_event
    WHERE emitted_at >= $1
      AND emitted_at < $2
    RETURNING ${METRIC_DAY_SOURCE_COLUMNS_SQL}
  ),
  ${metricDayAggregationCtes({
    activeDeviceCount: "metric_active_device_daily_count",
    eventCount: "metric_event_daily_count",
    failureCount: "metric_failure_daily_count",
  })}
  SELECT event_name, COUNT(*)::integer AS deleted_count
  FROM ${METRIC_DAY_SOURCE}
  GROUP BY event_name
`;
