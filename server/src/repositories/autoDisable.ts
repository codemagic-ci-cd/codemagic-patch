import {
  decideAutoDisable,
  noAutoDisableDecision,
  parseStoredAutoDisablePolicy,
  type AutoDisableCounts,
  type AutoDisableDecision,
  type AutoDisableJudgment,
  type StoredAutoDisablePolicy,
} from "../app/autoDisablePolicy";
import type {
  AutoDisablePolicy,
  DeploymentId,
  ReleaseId,
} from "../domain";
import { parseUtcDay } from "../domain";
import { STORED_METRIC_EVENT_NAMES } from "./metricDayAggregationSql";
import { mapReleaseRow, type ReleaseRow } from "./rowMappers";

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

export interface AutoDisableCandidate {
  alertedAt: Date | null;
  counts: AutoDisableCounts;
  deploymentId: DeploymentId;
  /**
   * 00:00Z of the first window day with raw events and no provisional
   * refresh yet; null when the window is covered. An uncovered release is
   * not judged.
   */
  firstUncoveredDay: Date | null;
  policy: AutoDisablePolicy;
  publishedAt: Date;
  releaseId: ReleaseId;
  targetPackageHash: string;
}

export interface AutoDisableEvaluation {
  candidate: AutoDisableCandidate;
  decision: AutoDisableDecision;
}

type CandidateRow = ReleaseRow & {
  applied: string;
  auto_disable: StoredAutoDisablePolicy;
  failed: string;
  first_uncovered_day: string | null;
};

/**
 * The newest published release of every deployment with auto-disable on, with
 * its Applied and crash-rollback Failed reports, in one statement.
 *
 * The window runs from the UTC day of the publish time, but not before the
 * fold watermark, through the database's current UTC day. Counts come from
 * the provisional aggregates only: Applied from
 * `metric_event_provisional_daily_count`, and crash rollbacks
 * (`reason = 'install_fail'`, `subtype = 'crash_rollback'`) from
 * `metric_failure_provisional_daily_count`; other Failed events are excluded
 * from both failed and total reports. A window day with raw events and no
 * `metric_provisional_day` row is not refreshed yet; the first such day is
 * returned so the release is not judged on a partial window. The raw table is
 * only probed for existence, per day, through `idx_metric_event_deployment`.
 *
 * A release whose hash an earlier live release of the deployment already
 * carried is left out: counts are keyed by hash, so it would inherit the
 * earlier release's outcomes.
 */
export async function listAutoDisableCandidates(
  pool: Queryable,
): Promise<AutoDisableCandidate[]> {
  const result = await pool.query<CandidateRow>(
    `
      WITH bounds AS (
        SELECT (now() AT TIME ZONE 'UTC')::date AS today, folded_before
        FROM metric_event_fold_state
      ),
      newest AS (
        SELECT DISTINCT ON (r.deployment_id)
          r.*,
          d.auto_disable
        FROM deployment d
        JOIN release r ON r.deployment_id = d.id
        WHERE (d.auto_disable ->> 'enabled') = 'true'
          AND r.status = 'published'
        ORDER BY r.deployment_id, r.created_at DESC, r.id DESC
      ),
      candidate AS (
        SELECT
          newest.*,
          GREATEST(
            (COALESCE(newest.processing_finished_at, newest.created_at) AT TIME ZONE 'UTC')::date,
            COALESCE(bounds.folded_before, '-infinity'::date)
          ) AS window_start,
          bounds.today
        FROM newest
        CROSS JOIN bounds
        WHERE newest.target_package_hash IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
            FROM release earlier
            WHERE earlier.deployment_id = newest.deployment_id
              AND earlier.target_package_hash = newest.target_package_hash
              AND earlier.status IN ('published', 'disabled')
              AND (earlier.created_at, earlier.id) < (newest.created_at, newest.id)
          )
      )
      SELECT
        candidate.*,
        applied_counts.applied,
        failed_counts.failed,
        uncovered.day::text AS first_uncovered_day
      FROM candidate
      CROSS JOIN LATERAL (
        SELECT
          COALESCE(SUM(event_count), 0)::bigint AS applied
        FROM metric_event_provisional_daily_count
        WHERE deployment_id = candidate.deployment_id
          AND day BETWEEN candidate.window_start AND candidate.today
          AND target_package_hash = candidate.target_package_hash
          AND event_name = 'Applied'
      ) applied_counts
      CROSS JOIN LATERAL (
        SELECT
          COALESCE(SUM(event_count), 0)::bigint AS failed
        FROM metric_failure_provisional_daily_count
        WHERE deployment_id = candidate.deployment_id
          AND day BETWEEN candidate.window_start AND candidate.today
          AND target_package_hash = candidate.target_package_hash
          AND reason = 'install_fail'
          AND subtype = 'crash_rollback'
      ) failed_counts
      LEFT JOIN LATERAL (
        SELECT days.day
        FROM (
          SELECT generate_series(candidate.window_start::timestamp, candidate.today::timestamp, interval '1 day')::date AS day
        ) days
        WHERE NOT EXISTS (
            SELECT 1
            FROM metric_provisional_day
            WHERE deployment_id = candidate.deployment_id
              AND day = days.day
          )
          AND EXISTS (
            SELECT 1
            FROM metric_event
            WHERE deployment_id = candidate.deployment_id
              AND event_name = ANY($1::text[])
              AND emitted_at >= (days.day::timestamp AT TIME ZONE 'UTC')
              AND emitted_at < ((days.day + 1)::timestamp AT TIME ZONE 'UTC')
          )
        ORDER BY days.day
        LIMIT 1
      ) uncovered ON true
    `,
    [STORED_METRIC_EVENT_NAMES],
  );

  return result.rows.map((row) => {
    const release = mapReleaseRow(row);
    return {
      alertedAt: release.autoDisableAlertedAt,
      counts: { applied: Number(row.applied), failed: Number(row.failed) },
      deploymentId: release.deploymentId,
      firstUncoveredDay:
        row.first_uncovered_day === null ? null : parseUtcDay(row.first_uncovered_day),
      policy: parseStoredAutoDisablePolicy(row.auto_disable),
      publishedAt: release.processingFinishedAt ?? release.createdAt,
      releaseId: release.id,
      targetPackageHash: release.targetPackageHash!,
    };
  });
}

/** Judges each candidate; an uncovered window is not judged. */
export async function evaluateAutoDisableDeployments(
  pool: Queryable,
  options: { now?: Date } = {},
): Promise<AutoDisableEvaluation[]> {
  const now = options.now ?? new Date();
  const candidates = await listAutoDisableCandidates(pool);
  return candidates.map((candidate) => ({
    candidate,
    decision:
      candidate.firstUncoveredDay !== null
        ? noAutoDisableDecision(candidate.counts)
        : decideAutoDisable({
            alertedAt: candidate.alertedAt,
            counts: candidate.counts,
            now,
            policy: candidate.policy,
            publishedAt: candidate.publishedAt,
          }),
  }));
}

/** What a later re-check compares the locked rows with. */
export function autoDisableJudgment(candidate: AutoDisableCandidate): AutoDisableJudgment {
  return {
    counts: candidate.counts,
    publishedAt: candidate.publishedAt,
  };
}

/** Whether `releaseId` is the deployment's newest published release. */
export async function isNewestPublishedRelease(
  client: Queryable,
  deploymentId: string,
  releaseId: string,
): Promise<boolean> {
  const newest = await client.query<{ id: string }>(
    `
      SELECT id
      FROM release
      WHERE deployment_id = $1
        AND status = 'published'
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `,
    [deploymentId],
  );
  return newest.rows[0]?.id === releaseId;
}
