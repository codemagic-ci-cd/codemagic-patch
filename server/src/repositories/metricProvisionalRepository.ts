import type { QueryConfig } from "pg";

import {
  QUERY_TIMEOUT_MS,
  queryWithTimeout,
  withTransaction,
  type DatabasePool,
} from "../db";
import { addUtcDays, foldCutoff, formatUtcDay, parseUtcDay, utcDay } from "../domain";
import {
  DEPLOYMENT_DAY_SOURCE_SQL,
  METRIC_DAY_SOURCE,
  STORED_METRIC_EVENT_NAMES,
  metricDayAggregationCtes,
} from "./metricDayAggregationSql";

interface Queryable {
  query<T>(sql: string | QueryConfig, values?: unknown[]): Promise<{ rows: T[] }>;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export interface MetricProvisionalSettings {
  /** Wait between refreshes of today's and yesterday's units. */
  recentTierMs: number;
  /** Wait between refreshes of older units. */
  olderTierMs: number;
  /** A unit waits at least this many times its last duration. */
  durationFactor: number;
  /** No unit waits longer than this. */
  maxWaitMs: number;
  /** Days the watermark may trail `foldCutoff(now)` before refreshes pause. */
  maxWatermarkLagDays: number;
  unitStatementTimeoutMs: number;
  unitWorkMem: string;
}

export const METRIC_PROVISIONAL_DEFAULTS: Readonly<MetricProvisionalSettings> = {
  durationFactor: 15,
  maxWaitMs: 2 * HOUR_MS,
  maxWatermarkLagDays: 2,
  olderTierMs: HOUR_MS,
  recentTierMs: 5 * MINUTE_MS,
  unitStatementTimeoutMs: 30 * MINUTE_MS,
  unitWorkMem: "128MB",
};

/**
 * Units whose last attempt failed, keyed by `deployment id + day`, kept by
 * the caller from one run to the next.
 */
export type MetricProvisionalFailures = Map<
  string,
  { consecutiveFailures: number; retryAtMs: number }
>;

export interface RefreshProvisionalMetricDaysOptions {
  now: Date;
  /** Read and updated by the run; a fresh map when omitted. */
  failures?: MetricProvisionalFailures;
  /** Fixed constants by default; tests override them. */
  settings?: Partial<MetricProvisionalSettings>;
  onUnitRefreshed?: (unit: MetricProvisionalUnitResult) => void;
  onUnitFailed?: (unit: MetricProvisionalUnitFailure) => void;
  /** Checked before each unit; a unit already started always finishes. */
  shouldStop?: () => boolean;
}

export interface MetricProvisionalUnitResult {
  deploymentId: string;
  /** 00:00Z of the refreshed UTC day. */
  day: Date;
  /** What the refresh statement took. */
  durationMs: number;
}

export interface MetricProvisionalUnitFailure {
  deploymentId: string;
  day: Date;
  error: unknown;
  /** The unit is not tried again before this, on the clock of `now`. */
  retryAt: Date;
}

export type RefreshProvisionalMetricDaysResult =
  | {
      /** The fold watermark is unset or too far behind; nothing ran. */
      outcome: "watermark_behind";
      foldedBefore: Date | null;
    }
  | {
      outcome: "ran";
      unitsRun: number;
      unitsFailed: number;
      /** Units skipped because they are waiting out an earlier failure. */
      unitsBackingOff: number;
      /** Units skipped because their deployment's lock was taken. */
      unitsLocked: number;
      durationMs: number;
    };

const PROVISIONAL_LOCK_KEY_SQL = "hashtextextended('metric_provisional:' || $1, 0)";

/**
 * Serializes the refresh of a deployment's provisional rows with
 * `clearDeployment`, which waits for it here. Transaction-scoped.
 */
export async function lockMetricProvisionalDeployment(
  client: Queryable,
  deploymentId: string,
): Promise<void> {
  await client.query(
    queryWithTimeout(
      `SELECT pg_advisory_xact_lock(${PROVISIONAL_LOCK_KEY_SQL})`,
      METRIC_PROVISIONAL_DEFAULTS.unitStatementTimeoutMs + MINUTE_MS,
      [deploymentId],
    ),
  );
}

/** The same lock without the wait: false when it is taken. */
async function tryLockMetricProvisionalDeployment(
  client: Queryable,
  deploymentId: string,
): Promise<boolean> {
  const result = await client.query<{ locked: boolean }>(
    `SELECT pg_try_advisory_xact_lock(${PROVISIONAL_LOCK_KEY_SQL}) AS locked`,
    [deploymentId],
  );
  return result.rows[0]?.locked === true;
}

const PROVISIONAL_TABLES = [
  "metric_event_provisional_daily_count",
  "metric_active_device_provisional_daily_count",
  "metric_failure_provisional_daily_count",
  "metric_provisional_day",
] as const;

/** The provisional tables have no foreign key, so removing a deployment's data deletes them by hand. */
export async function deleteProvisionalMetricRows(
  client: Queryable,
  deploymentIds: readonly string[],
): Promise<void> {
  for (const table of PROVISIONAL_TABLES) {
    await client.query(
      queryWithTimeout(
        `DELETE FROM ${table} WHERE deployment_id = ANY($1::text[])`,
        QUERY_TIMEOUT_MS.bulk,
        [deploymentIds],
      ),
    );
  }
}

interface ProvisionalUnit {
  deploymentId: string;
  day: Date;
  /** Microseconds since the epoch of the stored `refreshed_at`; null for a new unit. */
  version: string | null;
  durationMs: number | null;
  ageMs: number | null;
}

/**
 * Recomputes the provisional daily aggregates of every deployment and day not
 * folded yet that is due, one deployment and day per transaction, one after
 * another, so a run holds one connection of `pool` at a time. A unit that
 * failed is not tried again before its `retryAt`; one whose deployment's lock
 * is taken is left to the next run.
 */
export async function refreshProvisionalMetricDays(
  pool: DatabasePool,
  options: RefreshProvisionalMetricDaysOptions,
): Promise<RefreshProvisionalMetricDaysResult> {
  const settings = { ...METRIC_PROVISIONAL_DEFAULTS, ...options.settings };
  const startedAt = performance.now();

  const fold = await pool.query<{ folded_before: string | null }>(
    "SELECT folded_before::text AS folded_before FROM metric_event_fold_state",
  );
  const foldedBeforeText = fold.rows[0]?.folded_before ?? null;
  const foldedBefore =
    foldedBeforeText === null ? null : parseUtcDay(foldedBeforeText);
  const oldestAllowed = addUtcDays(
    foldCutoff(options.now),
    -settings.maxWatermarkLagDays,
  );
  if (foldedBefore === null || foldedBefore.getTime() < oldestAllowed.getTime()) {
    return { foldedBefore, outcome: "watermark_behind" };
  }

  // Reads ignore these already; this only keeps the tables small.
  for (const table of PROVISIONAL_TABLES) {
    await pool.query(`DELETE FROM ${table} WHERE day < $1::date`, [
      formatUtcDay(foldedBefore),
    ]);
  }

  const today = utcDay(options.now);
  const nowMs = options.now.getTime();
  const units = await findProvisionalUnits(pool, foldedBefore, today);
  const failures: MetricProvisionalFailures = options.failures ?? new Map();
  const candidates = new Set(units.map(unitKey));
  const backingOff = new Set<string>();
  for (const [key, failure] of failures) {
    if (!candidates.has(key)) {
      failures.delete(key);
    } else if (nowMs < failure.retryAtMs) {
      backingOff.add(key);
    }
  }

  const initialDaysByDeployment = new Map<string, ProvisionalUnit[]>();
  const regularRefreshes: ProvisionalUnit[] = [];
  const due = units.filter((unit) =>
    failures.has(unitKey(unit)) || isProvisionalUnitDue(unit, today, settings),
  );
  for (const unit of orderDueUnits(due, units)) {
    if (unit.version !== null) {
      if (!backingOff.has(unitKey(unit))) regularRefreshes.push(unit);
      continue;
    }
    const days = initialDaysByDeployment.get(unit.deploymentId);
    if (days) days.push(unit);
    else initialDaysByDeployment.set(unit.deploymentId, [unit]);
  }

  let unitsRun = 0;
  let unitsFailed = 0;
  let unitsLocked = 0;

  async function refresh(unit: ProvisionalUnit): Promise<boolean> {
    const key = unitKey(unit);
    const attemptStarted = performance.now();
    try {
      const outcome = await withTransaction(pool, (client) =>
        refreshProvisionalUnit(client, unit, settings),
      );
      if (outcome === "locked") {
        unitsLocked += 1;
        return false;
      }
      failures.delete(key);
      if (outcome === "superseded") {
        return true;
      }
      unitsRun += 1;
      options.onUnitRefreshed?.({
        day: unit.day,
        deploymentId: unit.deploymentId,
        durationMs: outcome,
      });
      return true;
    } catch (error) {
      unitsFailed += 1;
      // What a refresh as long as this attempt would wait, doubled per further failure.
      const consecutiveFailures = (failures.get(key)?.consecutiveFailures ?? 0) + 1;
      const waitMs = Math.min(
        unitWaitMs(unit.day, performance.now() - attemptStarted, today, settings) *
          2 ** (consecutiveFailures - 1),
        settings.maxWaitMs,
      );
      // From the failure, not from the start of a run that may be long.
      const retryAtMs = Math.round(nowMs + (performance.now() - startedAt) + waitMs);
      failures.set(key, { consecutiveFailures, retryAtMs });
      options.onUnitFailed?.({
        day: unit.day,
        deploymentId: unit.deploymentId,
        error,
        retryAt: new Date(retryAtMs),
      });
      return false;
    }
  }

  const result = () => ({
    durationMs: Math.round(performance.now() - startedAt),
    outcome: "ran" as const,
    unitsBackingOff: backingOff.size,
    unitsFailed,
    unitsLocked,
    unitsRun,
  });

  // A read trusts the provisional range through its newest day. Advance
  // each deployment oldest first, stopping at its first unfinished day.
  for (const days of initialDaysByDeployment.values()) {
    for (const unit of days) {
      if (options.shouldStop?.()) return result();
      if (backingOff.has(unitKey(unit)) || !(await refresh(unit))) break;
    }
  }

  for (const unit of regularRefreshes) {
    if (options.shouldStop?.()) break;
    await refresh(unit);
  }
  return result();
}

function unitKey(unit: Pick<ProvisionalUnit, "day" | "deploymentId">): string {
  return `${unit.deploymentId} ${formatUtcDay(unit.day)}`;
}

/**
 * Every deployment and day of `$1` with a raw row, plus those with a
 * provisional row already, unless the deployment is gone. The raw side probes `idx_metric_event_deployment`
 * once per deployment and day instead of scanning raw rows. The days are an
 * array rather than `generate_series` so the planner knows how many there
 * are. Ages are on the database clock, like `refreshed_at`.
 */
const FIND_PROVISIONAL_UNITS_SQL = `
  WITH days AS (
    SELECT unnest($1::date[]) AS day
  ),
  units AS (
    SELECT deployment.id AS deployment_id, days.day
    FROM deployment
    CROSS JOIN days
    WHERE EXISTS (
      SELECT 1
      FROM metric_event
      WHERE metric_event.deployment_id = deployment.id
        AND metric_event.event_name = ANY($2::text[])
        AND metric_event.emitted_at >= (days.day::timestamp AT TIME ZONE 'UTC')
        AND metric_event.emitted_at < ((days.day + 1)::timestamp AT TIME ZONE 'UTC')
    )
    UNION
    SELECT deployment_id, day
    FROM metric_provisional_day
    WHERE day = ANY($1::date[])
      AND EXISTS (
        SELECT 1 FROM deployment WHERE deployment.id = metric_provisional_day.deployment_id
      )
  )
  SELECT
    units.deployment_id,
    units.day::text AS day,
    (EXTRACT(EPOCH FROM provisional.refreshed_at) * 1000000)::bigint::text AS version,
    provisional.duration_ms,
    (EXTRACT(EPOCH FROM clock_timestamp() - provisional.refreshed_at) * 1000)::bigint::text AS age_ms
  FROM units
  LEFT JOIN metric_provisional_day provisional
    ON provisional.deployment_id = units.deployment_id
    AND provisional.day = units.day
`;

async function findProvisionalUnits(
  pool: DatabasePool,
  foldedBefore: Date,
  today: Date,
): Promise<ProvisionalUnit[]> {
  const days: Date[] = [];
  for (let day = foldedBefore; day.getTime() <= today.getTime(); day = addUtcDays(day, 1)) {
    days.push(day);
  }
  const result = await pool.query<{
    age_ms: string | null;
    day: string;
    deployment_id: string;
    duration_ms: number | null;
    version: string | null;
  }>(FIND_PROVISIONAL_UNITS_SQL, [days.map(formatUtcDay), STORED_METRIC_EVENT_NAMES]);

  return result.rows.map((row) => ({
    ageMs: row.age_ms === null ? null : Number(row.age_ms),
    day: parseUtcDay(row.day),
    deploymentId: row.deployment_id,
    durationMs: row.duration_ms,
    version: row.version,
  }));
}

/**
 * New units are always due. A refreshed one waits its tier (today and
 * yesterday, or older), stretched to `durationFactor` times its last
 * duration so a slow unit costs a bounded share of the time, up to
 * `maxWaitMs`.
 */
export function isProvisionalUnitDue(
  unit: Pick<ProvisionalUnit, "ageMs" | "day" | "durationMs">,
  today: Date,
  settings: MetricProvisionalSettings = METRIC_PROVISIONAL_DEFAULTS,
): boolean {
  if (unit.ageMs === null || unit.durationMs === null) {
    return true;
  }
  return unit.ageMs >= unitWaitMs(unit.day, unit.durationMs, today, settings);
}

/** The wait after a refresh that took `durationMs`; see `isProvisionalUnitDue`. */
function unitWaitMs(
  day: Date,
  durationMs: number,
  today: Date,
  settings: MetricProvisionalSettings,
): number {
  const recent = day.getTime() >= addUtcDays(today, -1).getTime();
  const tierMs = recent ? settings.recentTierMs : settings.olderTierMs;
  return Math.min(
    Math.max(tierMs, settings.durationFactor * durationMs),
    settings.maxWaitMs,
  );
}

/**
 * Shortest expected duration first within each refresh phase. A new unit is
 * expected to take what its deployment's newest refreshed day took, whether
 * that day is due or not. Within a deployment, new units run oldest day first.
 */
function orderDueUnits(
  dueUnits: ProvisionalUnit[],
  allUnits: ProvisionalUnit[],
): ProvisionalUnit[] {
  const newestDuration = new Map<string, { day: number; durationMs: number }>();
  for (const unit of allUnits) {
    if (unit.durationMs === null) {
      continue;
    }
    const known = newestDuration.get(unit.deploymentId);
    if (!known || unit.day.getTime() > known.day) {
      newestDuration.set(unit.deploymentId, {
        day: unit.day.getTime(),
        durationMs: unit.durationMs,
      });
    }
  }
  const expectedMs = (unit: ProvisionalUnit) =>
    unit.durationMs ?? newestDuration.get(unit.deploymentId)?.durationMs ?? 0;

  return [...dueUnits].sort(
    (left, right) =>
      expectedMs(left) - expectedMs(right) ||
      left.deploymentId.localeCompare(right.deploymentId) ||
      left.day.getTime() - right.day.getTime(),
  );
}

/**
 * Replaces one deployment's provisional rows of one UTC day: `$1` day start,
 * `$2` next day start, `$3` deployment id. The tables have no unique
 * constraint and the DELETEs see the statement's starting snapshot, so the
 * rows inserted here are never the ones deleted.
 */
const REFRESH_UNIT_SQL = `
  WITH deleted_event_counts AS (
    DELETE FROM metric_event_provisional_daily_count
    WHERE deployment_id = $3
      AND day = ($1::timestamptz AT TIME ZONE 'UTC')::date
  ),
  deleted_active_device_counts AS (
    DELETE FROM metric_active_device_provisional_daily_count
    WHERE deployment_id = $3
      AND day = ($1::timestamptz AT TIME ZONE 'UTC')::date
  ),
  deleted_failure_counts AS (
    DELETE FROM metric_failure_provisional_daily_count
    WHERE deployment_id = $3
      AND day = ($1::timestamptz AT TIME ZONE 'UTC')::date
  ),
  ${METRIC_DAY_SOURCE} AS (${DEPLOYMENT_DAY_SOURCE_SQL}),
  ${metricDayAggregationCtes({
    activeDeviceCount: "metric_active_device_provisional_daily_count",
    eventCount: "metric_event_provisional_daily_count",
    failureSummaryCount: "metric_failure_provisional_daily_count",
  })}
  SELECT 1
`;

/**
 * Returns the statement's duration; "locked" when a clear or another
 * instance's refresh holds the deployment's lock, so one deployment cannot
 * stall the run; "superseded" when another instance refreshed the unit first.
 */
async function refreshProvisionalUnit(
  client: Queryable,
  unit: ProvisionalUnit,
  settings: MetricProvisionalSettings,
): Promise<number | "locked" | "superseded"> {
  if (!(await tryLockMetricProvisionalDeployment(client, unit.deploymentId))) {
    return "locked";
  }

  const current = await client.query<{ version: string }>(
    `
      SELECT (EXTRACT(EPOCH FROM refreshed_at) * 1000000)::bigint::text AS version
      FROM metric_provisional_day
      WHERE deployment_id = $1
        AND day = $2::date
    `,
    [unit.deploymentId, formatUtcDay(unit.day)],
  );
  if ((current.rows[0]?.version ?? null) !== unit.version) {
    return "superseded";
  }

  await client.query(
    "SELECT set_config('work_mem', $1, true), set_config('statement_timeout', $2, true)",
    [settings.unitWorkMem, String(settings.unitStatementTimeoutMs)],
  );
  const clock = await client.query<{ now: Date }>("SELECT clock_timestamp() AS now");
  const refreshedAt = clock.rows[0]?.now;
  const started = performance.now();
  await client.query(
    // Margin over unitStatementTimeoutMs so Postgres cancels slow units first
    // while a silent TCP socket still fails instead of hanging indefinitely.
    queryWithTimeout(REFRESH_UNIT_SQL, settings.unitStatementTimeoutMs + MINUTE_MS, [
      unit.day,
      addUtcDays(unit.day, 1),
      unit.deploymentId,
    ]),
  );
  const durationMs = Math.round(performance.now() - started);

  await client.query(
    `
      INSERT INTO metric_provisional_day (deployment_id, day, refreshed_at, duration_ms)
      VALUES ($1, $2::date, $3, $4)
      ON CONFLICT (deployment_id, day) DO UPDATE
      SET refreshed_at = EXCLUDED.refreshed_at,
          duration_ms = EXCLUDED.duration_ms
    `,
    [unit.deploymentId, formatUtcDay(unit.day), refreshedAt, durationMs],
  );

  return durationMs;
}
