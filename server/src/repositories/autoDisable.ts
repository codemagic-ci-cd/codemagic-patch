import {
  decidePhasedRollout,
  parseStoredPhasedRollout,
  type PhasedRolloutCounts,
  type PhasedRolloutDecision,
} from "../app/phasedRolloutPolicy";
import type { Release, PhasedRolloutPolicy } from "../domain/types";
import {
  decideAutoDisable,
  noAutoDisableDecision,
  parseStoredAutoDisablePolicy,
  type AutoDisableCounts,
  type AutoDisableDecision,
  type StoredAutoDisablePolicy,
} from "../app/autoDisablePolicy";
import type { AutoDisablePolicy, DeploymentId, ReleaseId } from "../domain";
import { parseUtcDay } from "../domain";
import { STORED_METRIC_EVENT_NAMES } from "./metricDayAggregationSql";
import { mapReleaseRow, type ReleaseRow } from "./rowMappers";

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

export interface AutoDisableCandidate {
  release: Release;
  /** The deployment's newest published release; only that one advances a phased rollout. */
  newest: boolean;
  phasedPolicy: PhasedRolloutPolicy;
  cumulative: PhasedRolloutCounts;
  activeJob: boolean;
  advancing: boolean;
  lastJobFailed: boolean;
  alertedAt: Date | null;
  counts: AutoDisableCounts;
  deploymentId: DeploymentId;
  /**
   * 00:00Z of the first window day whose provisional counts cannot be used:
   * it has raw events and no refresh yet, or crash rollbacks of the hash
   * without a version. Null when the window is covered. An uncovered release
   * is not judged.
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
  deployment_policy: unknown;
  active_job: boolean;
  advancing: boolean;
  latest_status: string | null;
  is_newest: boolean;
  folded_applied: string;
  folded_failed: string;
  applied: string;
  auto_disable: StoredAutoDisablePolicy;
  failed: string;
  first_uncovered_day: string | null;
};

/**
 * One `(id, binary_version)` row per binary version that receives a release: the
 * newest published release whose active target counts for it, as the worker picks the
 * manifest target. `scope` is a condition on `r.deployment_id`.
 */
function deliveredReleasesSql(scope: string): string {
  return `
    SELECT DISTINCT ON (r.deployment_id, rt.binary_version) r.id, rt.binary_version
    FROM release r
    JOIN release_target rt ON rt.release_id = r.id AND rt.status = 'active'
    LEFT JOIN binary_version_fingerprint registered
      ON registered.deployment_id = r.deployment_id
     AND registered.binary_version = rt.binary_version
    WHERE r.status = 'published'
      AND ${scope}
      AND rt.reconcile_generation = (
        SELECT MAX(reconcile_generation)
        FROM release_target
        WHERE release_id = r.id AND status = 'active'
      )
      AND (
        rt.resolution_source = 'explicit'
        OR (
          r.fingerprint = registered.fingerprint
          AND (registered.expansion_floor IS NULL OR r.created_at >= registered.expansion_floor)
        )
      )
    ORDER BY r.deployment_id, rt.binary_version, r.created_at DESC, r.id DESC
  `;
}

/**
 * Counts Applied and crash rollbacks of the release's hash from the binary versions it is
 * delivered to. Releases may share a hash: only one is delivered to a version, so no
 * provisional report counts for two of them.
 */
export async function listAutoDisableCandidates(
  pool: Queryable,
  deploymentId?: string,
  releaseId?: string,
): Promise<AutoDisableCandidate[]> {
  const result = await pool.query<CandidateRow>(
    `
      WITH bounds AS (
        SELECT (now() AT TIME ZONE 'UTC')::date AS today, folded_before
        FROM metric_event_fold_state
      ),
      delivered_ids AS (
        SELECT id, array_agg(binary_version) AS delivered_versions
        FROM (${deliveredReleasesSql(`
        r.deployment_id IN (
          SELECT id
          FROM deployment
          WHERE (auto_disable ->> 'enabled' = 'true' OR phased_rollout ->> 'enabled' = 'true')
            AND ($2::text IS NULL OR id = $2)
        )
      `)}) delivered_pairs
        GROUP BY id
      ),
      delivered AS (
        SELECT
          r.*,
          delivered_ids.delivered_versions,
          d.auto_disable, d.phased_rollout AS deployment_policy,
          NOT EXISTS (
            SELECT 1
            FROM release later
            WHERE later.deployment_id = r.deployment_id
              AND later.status = 'published'
              AND (later.created_at, later.id) > (r.created_at, r.id)
          ) AS is_newest
        FROM delivered_ids
        JOIN release r ON r.id = delivered_ids.id
        JOIN deployment d ON d.id = r.deployment_id
      ),
      candidate AS (
        SELECT
          delivered.*,
          (COALESCE(delivered.processing_finished_at, delivered.created_at) AT TIME ZONE 'UTC')::date AS publish_day,
          GREATEST(
            (COALESCE(delivered.processing_finished_at, delivered.created_at) AT TIME ZONE 'UTC')::date,
            COALESCE(bounds.folded_before, '-infinity'::date)
          ) AS window_start,
          bounds.today
        FROM delivered
        CROSS JOIN bounds
        WHERE delivered.target_package_hash IS NOT NULL
          AND ($3::text IS NULL OR delivered.id = $3)
      )
      SELECT
        candidate.*,
        EXISTS (SELECT 1 FROM release_job WHERE deployment_id = candidate.deployment_id AND status IN ('queued','running')) AS active_job,
        latest.status AS latest_status,
        latest.status IN ('queued','running') AND latest.patch_changes ? 'rollout_percentage' AS advancing,
        (SELECT COALESCE(SUM(event_count), 0) FROM metric_event_daily_count
          WHERE candidate.deployment_policy ->> 'enabled' = 'true'
            AND deployment_id = candidate.deployment_id AND target_package_hash = candidate.target_package_hash
            AND day >= candidate.publish_day AND day < candidate.window_start AND event_name = 'Applied'
            AND binary_version = ANY(candidate.delivered_versions)) AS folded_applied,
        (SELECT COALESCE(SUM(event_count), 0) FROM metric_failure_daily_count
          WHERE candidate.deployment_policy ->> 'enabled' = 'true'
            AND deployment_id = candidate.deployment_id AND target_package_hash = candidate.target_package_hash
            AND day >= candidate.publish_day AND day < candidate.window_start
            AND reason = 'install_fail' AND subtype = 'crash_rollback') AS folded_failed,
        applied_counts.applied,
        failed_counts.failed,
        uncovered.day::text AS first_uncovered_day
      FROM candidate
      LEFT JOIN LATERAL (
        SELECT status, patch_changes FROM release_job WHERE release_id = candidate.id
        ORDER BY created_at DESC, id DESC LIMIT 1
      ) latest ON true
      CROSS JOIN LATERAL (
        SELECT
          COALESCE(SUM(event_count), 0)::bigint AS applied
        FROM metric_event_provisional_daily_count
        WHERE deployment_id = candidate.deployment_id
          AND day BETWEEN candidate.window_start AND candidate.today
          AND target_package_hash = candidate.target_package_hash
          AND event_name = 'Applied'
          AND binary_version = ANY(candidate.delivered_versions)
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
          AND binary_version = ANY(candidate.delivered_versions)
      ) failed_counts
      CROSS JOIN LATERAL (
        SELECT MIN(day) AS day
        FROM (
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
          UNION ALL
          -- Rows of a server that predates the column. A UNION and not an OR above: the OR
          -- turns the anti-join into a subplan per day, costly enough to trigger JIT.
          SELECT day
          FROM metric_failure_provisional_daily_count
          WHERE deployment_id = candidate.deployment_id
            AND day BETWEEN candidate.window_start AND candidate.today
            AND target_package_hash = candidate.target_package_hash
            AND reason = 'install_fail'
            AND subtype = 'crash_rollback'
            AND binary_version IS NULL
        ) uncovered_days
      ) uncovered
    `,
    [STORED_METRIC_EVENT_NAMES, deploymentId ?? null, releaseId ?? null],
  );

  return result.rows.map((row) => {
    const release = mapReleaseRow(row);
    return {
      release,
      newest: row.is_newest,
      phasedPolicy: parseStoredPhasedRollout(row.deployment_policy),
      activeJob: row.active_job,
      advancing: !!row.advancing,
      lastJobFailed:
        row.latest_status === "failed" || row.latest_status === "dead_letter",
      cumulative: {
        applied: Number(row.applied) + Number(row.folded_applied),
        failed: Number(row.failed),
        unattributedFailed: Number(row.folded_failed),
      },
      alertedAt: release.autoDisableAlertedAt,
      counts: { applied: Number(row.applied), failed: Number(row.failed) },
      deploymentId: release.deploymentId,
      firstUncoveredDay:
        row.first_uncovered_day === null
          ? null
          : parseUtcDay(row.first_uncovered_day),
      policy: parseStoredAutoDisablePolicy(row.auto_disable),
      publishedAt: release.processingFinishedAt ?? release.createdAt,
      releaseId: release.id,
      targetPackageHash: release.targetPackageHash!,
    };
  });
}

/** An uncovered window is not judged. */
function decideCandidate(
  candidate: AutoDisableCandidate,
  now: Date,
): AutoDisableDecision {
  return candidate.firstUncoveredDay !== null
    ? noAutoDisableDecision(candidate.counts)
    : decideAutoDisable({ ...candidate, now });
}

export async function evaluateAutoDisableDeployments(
  pool: Queryable,
  options: { now?: Date } = {},
): Promise<AutoDisableEvaluation[]> {
  const now = options.now ?? new Date();
  const candidates = await listAutoDisableCandidates(pool);
  return candidates.map((candidate) => ({
    candidate,
    decision: decideCandidate(candidate, now),
  }));
}

/**
 * Judges one release again on what the database holds now, for a caller that
 * holds the deployment and release locks. Null when no binary version
 * receives it any more.
 */
export async function rejudgeRelease(
  client: Queryable,
  deploymentId: DeploymentId,
  releaseId: ReleaseId,
  now: Date,
): Promise<AutoDisableDecision | null> {
  const [current] = await listAutoDisableCandidates(
    client,
    deploymentId,
    releaseId,
  );
  return current ? decideCandidate(current, now) : null;
}

export async function requireDisable(
  client: Queryable,
  release: Release,
  now: Date,
): Promise<boolean> {
  const decision = await rejudgeRelease(
    client,
    release.deploymentId,
    release.id,
    now,
  );
  return decision?.disable ?? false;
}

export function phasedDecision(
  candidate: AutoDisableCandidate,
  now: Date,
): PhasedRolloutDecision {
  // Alert deduplication must never make a still-unhealthy release eligible.
  const safety = decideCandidate({ ...candidate, alertedAt: null }, now);
  return decidePhasedRollout(
    candidate.phasedPolicy,
    {
      ...candidate.release,
      eligible: candidate.newest,
      activeJob: candidate.activeJob,
      advancing: candidate.advancing,
      lastJobFailed: candidate.lastJobFailed,
      autoDisableBlocked: safety.alert || safety.disable,
    },
    candidate.firstUncoveredDay ? null : candidate.cumulative,
    now,
  );
}

export function requireStep(percentage: number) {
  return async (client: Queryable, release: Release, now: Date) => {
    const [current] = await listAutoDisableCandidates(
      client,
      release.deploymentId,
      release.id,
    );
    if (!current || current.releaseId !== release.id) return false;
    const step = phasedDecision(current, now);
    if (
      step.state !== "waiting" ||
      step.blockers.length ||
      step.next_percentage !== percentage ||
      !step.health
    )
      return false;
    return { kind: "phased_rollout" as const, ...step.health };
  };
}
