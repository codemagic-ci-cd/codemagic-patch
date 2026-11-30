import type { Pool } from "pg";

import {
  addUtcDays,
  isExpiredMetricEvent,
  isFutureMetricEvent,
  parseUtcDay,
  utcDay,
  type BinaryVersionFilter,
  type DeploymentId,
  type FailureCodeBreakdownList,
  type FailureDistribution,
  type FailureDistributionEntry,
  type FailureEventPage,
  type MetricEventName,
  type MetricIngestResult,
  type ReleaseDeliveryBreakdown,
  type ReleaseId,
  type ReleaseMetrics,
} from "../domain";
import { isQueryTimeoutError, withTransaction, type DatabasePool } from "../db";
import {
  activeDeviceFilterKey,
  binaryVersionFilterValues,
  binaryVersionMatchSql,
} from "./binaryVersionFilterSql";
import { FAILURE_SUBTYPE_EXPR_SQL } from "./metricDayAggregationSql";
import type { MetricEventRow } from "./rowMappers";
import {
  createWriteBatcher,
  type WriteBatcher,
  type WriteBatcherStats,
} from "./writeBatcher";

export interface PersistMetricEventInput {
  attributes: Record<string, unknown> | null;
  binaryVersion: string | null;
  deploymentKey: string;
  deviceId: string;
  emittedAt: Date;
  eventId: string;
  eventName: MetricEventName;
  failurePayload: Record<string, unknown> | null;
  id: string;
  platform: string | null;
  /** Server clock at receipt; the retention checks measure `emittedAt` against it. */
  receivedAt: Date;
  runningPackageHash: string | null;
  targetPackageHash: string | null;
}

export type PersistMetricEventResult = MetricIngestResult;

export interface TimeseriesBucketRow {
  activeDevices: number;
  bucketStart: Date;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
}

export interface BinaryVersionReleaseMetrics {
  /** Null for events that reported no binary version. */
  binaryVersion: string | null;
  downloaded: number;
  failed: number;
  installed: number;
  success: number;
}

export interface DeploymentTimeseriesRows {
  /** Distinct non-null binary versions in the range, ignoring any filter. */
  binaryVersions: string[];
  /** One series per selected target_package_hash, ranked by in-range volume. */
  series: Array<{
    points: TimeseriesBucketRow[];
    targetPackageHash: string | null;
  }>;
  seriesTruncated: boolean;
  /**
   * When the newest provisional day inside the range was computed; null when
   * the range holds none or every unfolded day was read from raw rows.
   */
  refreshedAt: Date | null;
  /** Deployment-wide rollup: each device counted once per bucket. */
  totals: TimeseriesBucketRow[];
}

export interface ReleaseDeliveryLookup {
  createdAt: Date;
  deploymentId: DeploymentId;
  releaseId: ReleaseId;
  targetBinaryVersion: string;
  targetPackageHash: string | null;
}

export interface ListFailureCodesOptions {
  /** Exactly one reason; the reason rows themselves come from the counters. */
  reason: string;
  /** Null aggregates every target hash in the deployment. */
  targetPackageHashes: readonly string[] | null;
}

export interface ListFailureBucketOptions extends ListFailureCodesOptions {
  /** Null selects the bucket of failures whose payload carried no code. */
  code: string | null;
}

export interface ListFailureDistributionOptions
  extends ListFailureBucketOptions {
  /** Entries kept per axis; the rest of the tail is counted but not listed. */
  limit: number;
}

export interface ListFailureEventsOptions extends ListFailureBucketOptions {
  /** Opaque `(emitted_at, id)` cursor; null starts at the newest event. */
  cursor: string | null;
  limit: number;
}

/**
 * Rows one shared ingest statement carries at most. Each `Failed` or
 * `Applied` among them takes an advisory lock, and those come out of
 * PostgreSQL's shared lock table, so the cap also bounds what the concurrent
 * statements of every server instance can hold there.
 */
const METRIC_EVENT_BATCH_ROWS = 200;
/**
 * Most shared ingest statements, and so pool connections, in use at once.
 * Statements are shared only while every writer is busy, so more writers
 * mean smaller batches.
 */
const METRIC_EVENT_MAX_CONCURRENT_WRITES = 4;
/**
 * Rows that may wait for a shared ingest statement. Past it ingest fails the
 * request, which the client retries, rather than queue without bound.
 */
const METRIC_EVENT_PENDING_ROWS = 10_000;

type MetricEventBatcher = WriteBatcher<
  PersistMetricEventInput,
  PersistMetricEventResult
>;

export interface MetricsRepository {
  /** Resolves once every ingest write already accepted has settled. */
  drainMetricEvents(): Promise<void>;
  getReleaseDeliveryBreakdown(
    input: ReleaseDeliveryLookup,
  ): Promise<ReleaseDeliveryBreakdown>;
  listDeploymentTimeseries(
    deploymentId: DeploymentId,
    range: {
      binaryVersion: BinaryVersionFilter | null;
      from: Date;
      seriesLimit: number;
      to: Date;
    },
  ): Promise<DeploymentTimeseriesRows>;
  listFailureCodes(
    deploymentId: DeploymentId,
    options: ListFailureCodesOptions,
  ): Promise<FailureCodeBreakdownList>;
  listFailureDistribution(
    deploymentId: DeploymentId,
    options: ListFailureDistributionOptions,
  ): Promise<FailureDistribution>;
  listFailureEvents(
    deploymentId: DeploymentId,
    options: ListFailureEventsOptions,
  ): Promise<FailureEventPage>;
  listReleaseMetricsForDeployment(
    deploymentId: DeploymentId,
    targetPackageHashes: Array<string | null>,
  ): Promise<Map<string, ReleaseMetrics>>;
  /** Lifetime counters for one package hash, one row per reported binary version. */
  listReleaseMetricsByBinaryVersion(
    deploymentId: DeploymentId,
    targetPackageHash: string,
  ): Promise<BinaryVersionReleaseMetrics[]>;
  persistMetricEvent(
    input: PersistMetricEventInput,
  ): Promise<PersistMetricEventResult>;
  /** One result per input, in input order. */
  persistMetricEvents(
    inputs: readonly PersistMetricEventInput[],
  ): Promise<PersistMetricEventResult[]>;
  /** Ingest write statistics since the previous call. */
  takeMetricEventWriteStats(): WriteBatcherStats;
}

interface Queryable {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

export const ZERO_RELEASE_METRICS: ReleaseMetrics = {
  active: 0,
  downloaded: 0,
  failed: 0,
  failureReasonDetailCounts: emptyRecord(),
  failureReasons: emptyRecord(),
  failureSubtypes: emptyRecord(),
  installed: 0,
  success: 0,
};

export const ZERO_RELEASE_DELIVERY: ReleaseDeliveryBreakdown = {
  fullBundle: { downloads: 0, sizeBytes: null },
  patch: { downloads: 0, sizeBytes: null, fromReleaseLabel: null },
  embeddedPatch: { downloads: 0, sizeBytes: null },
};

/**
 * A metric read cancelled by the read pool's statement timeout, or one that
 * waited too long for a read connection or for a new one to open.
 */
export class MetricsReadTimeoutError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("metrics read timed out", options);
    this.name = "MetricsReadTimeoutError";
  }
}

const STATEMENT_TIMEOUT_SQLSTATE = "57014";
// pg-pool reports its timeouts by message alone: the wait for a connection
// of a full pool, and the opening of a new one.
const POOL_TIMEOUT_MESSAGES = new Set([
  "timeout exceeded when trying to connect",
  "Connection terminated due to connection timeout",
]);

function isMetricsReadTimeout(error: unknown): boolean {
  return (
    isQueryTimeoutError(error) ||
    (error instanceof Error &&
      ((error as { code?: unknown }).code === STATEMENT_TIMEOUT_SQLSTATE ||
        POOL_TIMEOUT_MESSAGES.has(error.message)))
  );
}

async function metricsRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw isMetricsReadTimeout(error)
      ? new MetricsReadTimeoutError({ cause: error })
      : error;
  }
}

/** `readPool`, with its timeouts thrown as `MetricsReadTimeoutError`. */
function createMetricsReader(readPool: Queryable): Queryable {
  return { query: (sql, values) => metricsRead(() => readPool.query(sql, values)) };
}

/**
 * Runs each statement with `statement_timeout` set to what is left of
 * `limitMs` from now on; without a limit, `client` as it is. `now` is the
 * clock in ms; tests set it.
 */
export function withinReadTimeLimit(
  client: Queryable,
  limitMs: number | undefined,
  now: () => number = () => performance.now(),
): Queryable {
  if (limitMs === undefined) {
    return client;
  }
  const startedAt = now();
  return {
    async query<T>(sql: string, values?: unknown[]) {
      const leftMs = Math.ceil(limitMs - (now() - startedAt));
      if (leftMs <= 0) {
        throw new MetricsReadTimeoutError();
      }
      await client.query("SELECT set_config('statement_timeout', $1, true)", [String(leftMs)]);
      return client.query<T>(sql, values);
    },
  };
}

/** Provisional days refreshed longer ago than this send the timeseries back to raw rows. */
const PROVISIONAL_STALE_AFTER_MS = 3 * 60 * 60 * 1000;

/**
 * Reads of `metric_event` and its daily aggregates go to `readPool`; ingest
 * and the release-table lookups stay on `pool`.
 */
export function createPostgresMetricsRepository(
  pool: DatabasePool | Pool,
  readPool: DatabasePool | Pool = pool,
  options: {
    provisionalStaleAfterMs?: number;
    /** One limit for all statements of a timeseries read together, in ms. */
    readTimeLimitMs?: number;
  } = {},
): MetricsRepository {
  const reads = createMetricsReader(readPool);
  const provisionalStaleAfterMs =
    options.provisionalStaleAfterMs ?? PROVISIONAL_STALE_AFTER_MS;
  const batcher: MetricEventBatcher = createWriteBatcher({
    flush: (inputs) => writeMetricEvents(pool, inputs),
    isRowFault: isDataError,
    maxBatchRows: METRIC_EVENT_BATCH_ROWS,
    // Half the pool at most, so ingest under load leaves connections for
    // every other query.
    maxConcurrentWrites: Math.max(
      1,
      Math.min(
        METRIC_EVENT_MAX_CONCURRENT_WRITES,
        Math.floor(pool.options.max / 2),
      ),
    ),
    maxPendingRows: METRIC_EVENT_PENDING_ROWS,
  });

  return {
    drainMetricEvents() {
      return batcher.drain();
    },

    async getReleaseDeliveryBreakdown(input) {
      const [downloads, artifacts, previous, embeddedHashes] = await Promise.all([
        countDownloadsByDeliveryType(
          reads,
          input.deploymentId,
          input.targetPackageHash,
        ),
        loadReleaseArtifactSizes(pool, input),
        findPreviousReleaseJump(pool, input),
        listEmbeddedPackageHashes(pool, input),
      ]);

      const previousHash = previous?.targetPackageHash ?? null;
      const previousPatchSize =
        previousHash === null
          ? null
          : (artifacts.patchSizes.get(previousHash) ?? null);
      const embeddedHash = embeddedHashes.find((hash) =>
        artifacts.patchSizes.has(hash),
      );
      const embeddedPatchSize =
        embeddedHash === undefined
          ? null
          : (artifacts.patchSizes.get(embeddedHash) ?? null);

      return {
        fullBundle: {
          downloads: downloads.fullBundle,
          sizeBytes: artifacts.fullBundleSize,
        },
        patch: {
          downloads: downloads.patch,
          sizeBytes: previousPatchSize,
          fromReleaseLabel: previous?.releaseLabel ?? null,
        },
        embeddedPatch: {
          downloads: downloads.embeddedPatch,
          sizeBytes: embeddedPatchSize,
        },
      };
    },

    async persistMetricEvent(input) {
      const [result] = await persistMetricEvents(batcher, [input]);
      return requireRow(result, "metric_event");
    },

    persistMetricEvents(inputs) {
      return persistMetricEvents(batcher, inputs);
    },

    takeMetricEventWriteStats() {
      return batcher.takeStats();
    },

    async listDeploymentTimeseries(deploymentId, range) {
      // One GROUPING SETS pass yields both the per-hash series rows and the
      // deployment-wide rollup. Ranking happens over those bucketed rows so
      // only the requested number of series leaves PostgreSQL, while totals
      // still cover every hash in the range. The version list ignores
      // `binaryVersion` so a filtered chart can still name the other versions.
      //
      // A day comes from one of three sources: days before the fold
      // watermark from the daily aggregates; the days from the watermark
      // through the deployment's newest provisional day `B` from the
      // provisional aggregates; anything after `B` from raw rows. With no
      // provisional day, or one refreshed longer ago than
      // `provisionalStaleAfterMs`, there is no `B` and every unfolded day is
      // read raw. Aggregates cannot split a day, so `to` is rounded up to the
      // next UTC midnight for every source, as the route rounds `from` down
      // to its UTC day: every bucket is a whole day, and a `to` inside a day
      // reads the same rows whichever source holds it. The response still
      // echoes `to` as given.
      //
      // The bounds statement and both queries share one REPEATABLE READ
      // snapshot. A fold commits a day's aggregates and the watermark
      // together, so in that snapshot each day is in exactly one source: a
      // fold or refresh committing during the read is not seen, and the
      // provisional rows of a day already folded, which the refresh deletes
      // later, fall before the watermark and are not read. The bounds go in
      // as plain parameters, not subqueries, so the planner sees real values
      // and a raw read whose columns an index covers never visits the table.
      // Raw rows are bucketed by UTC day explicitly so they line up with the
      // aggregate days whatever the session TimeZone is. Distinct devices are
      // compared in the C collation, which finds the same duplicates as the
      // database locale for a fraction of the sort.
      //
      // Without `B`, raw rows are read without the fold watermark. A replica
      // from before the ingest cutoff can still write a raw row for a folded
      // day during a rolling upgrade, and it is counted on top of that day's
      // aggregates; only an event past the SDK's 7-day limit gets there, so
      // the overlap is accepted. The sources are summed per bucket, and
      // Active-device rows per join key before the join, so a repeated key
      // cannot multiply the other counts.
      const toDay = utcDay(range.to);
      const end =
        toDay.getTime() === range.to.getTime() ? toDay : addUtcDays(toDay, 1);
      const eventNames = [
        "Downloaded",
        "Ready",
        "Installed",
        "Applied",
        "Success",
        "Failed",
        "Active",
      ];
      // Every statement runs in order on one read connection, so one
      // timeseries read holds one of the read pool's connections, for at
      // most `readTimeLimitMs` in all.
      const { binaryVersions, provisional, result } = await metricsRead(() =>
        withTransaction(readPool, async (connection) => {
          const client = withinReadTimeLimit(connection, options.readTimeLimitMs);
          await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
          // `used_refreshed_at`: of the newest provisional day inside the
          // requested range, so null when the range has none.
          const bounds = await client.query<{
            folded_before: string | null;
            newest_day: string | null;
            stale: boolean | null;
            used_refreshed_at: Date | null;
          }>(
            `
              SELECT
                fold.folded_before::text AS folded_before,
                days.newest_day::text AS newest_day,
                days.stale,
                days.used_refreshed_at
              FROM metric_event_fold_state fold
              LEFT JOIN LATERAL (
                SELECT
                  MAX(day) AS newest_day,
                  BOOL_OR(
                    refreshed_at < now() - make_interval(secs => $2::double precision / 1000)
                  ) AS stale,
                  (
                    ARRAY_AGG(refreshed_at ORDER BY day DESC) FILTER (
                      WHERE day >= ($3::timestamptz AT TIME ZONE 'UTC')::date
                        AND day < ($4::timestamptz AT TIME ZONE 'UTC')::date
                    )
                  )[1] AS used_refreshed_at
                FROM metric_provisional_day
                WHERE deployment_id = $1
                  AND day >= fold.folded_before
              ) days ON true
            `,
            [deploymentId, provisionalStaleAfterMs, range.from, end],
          );
          const boundsRow = bounds.rows[0];
          const provisional =
            boundsRow?.folded_before && boundsRow.newest_day && !boundsRow.stale
              ? {
                  from: boundsRow.folded_before,
                  refreshedAt: boundsRow.used_refreshed_at,
                  through: boundsRow.newest_day,
                }
              : null;
          const afterNewest = provisional
            ? addUtcDays(parseUtcDay(provisional.through), 1)
            : null;
          const rawFrom =
            afterNewest && afterNewest.getTime() > range.from.getTime()
              ? afterNewest
              : range.from;

          const result = await client.query<{
            active_devices: number;
            bucket_start: Date;
            downloaded: number;
            failed: number;
            installed: number;
            is_total: boolean;
            series_truncated: boolean;
            success: number;
            target_package_hash: string | null;
          }>(
            `
              WITH aggregate_counts AS (
                SELECT day, target_package_hash, binary_version, event_name, event_count
                FROM metric_event_daily_count
                WHERE deployment_id = $1
                  AND day >= ($2::timestamptz AT TIME ZONE 'UTC')::date
                  AND day < ($3::timestamptz AT TIME ZONE 'UTC')::date
                UNION ALL
                SELECT day, target_package_hash, binary_version, event_name, event_count
                FROM metric_event_provisional_daily_count
                WHERE deployment_id = $1
                  AND day >= ($2::timestamptz AT TIME ZONE 'UTC')::date
                  AND day < ($3::timestamptz AT TIME ZONE 'UTC')::date
                  AND day >= $11::date
                  AND day <= $12::date
              ),
              folded_counts AS (
                SELECT
                  day,
                  target_package_hash,
                  (GROUPING(target_package_hash) = 1) AS is_total,
                  COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Downloaded'), 0)::integer AS downloaded,
                  COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Ready'), 0)::integer AS installed,
                  COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Applied'), 0)::integer AS success,
                  COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Failed'), 0)::integer AS failed
                FROM aggregate_counts
                WHERE ${binaryVersionMatchSql("binary_version", "$6", "$7")}
                GROUP BY GROUPING SETS ((day, target_package_hash), (day))
              ),
              aggregate_active_devices AS (
                SELECT day, scope, target_package_hash, device_count
                FROM metric_active_device_daily_count
                WHERE deployment_id = $1
                  AND version_filter = $8
                  AND version_value = $9
                  AND day >= ($2::timestamptz AT TIME ZONE 'UTC')::date
                  AND day < ($3::timestamptz AT TIME ZONE 'UTC')::date
                UNION ALL
                SELECT day, scope, target_package_hash, device_count
                FROM metric_active_device_provisional_daily_count
                WHERE deployment_id = $1
                  AND version_filter = $8
                  AND version_value = $9
                  AND day >= ($2::timestamptz AT TIME ZONE 'UTC')::date
                  AND day < ($3::timestamptz AT TIME ZONE 'UTC')::date
                  AND day >= $11::date
                  AND day <= $12::date
              ),
              folded_active_devices AS (
                SELECT day, scope, target_package_hash, SUM(device_count) AS device_count
                FROM aggregate_active_devices
                GROUP BY day, scope, target_package_hash
              ),
              buckets_by_source AS (
                SELECT
                  date_trunc('day', emitted_at, 'UTC') AS bucket_start,
                  target_package_hash,
                  (GROUPING(target_package_hash) = 1) AS is_total,
                  COUNT(DISTINCT device_id COLLATE "C") FILTER (WHERE event_name = 'Active')::integer AS active_devices,
                  COUNT(*) FILTER (WHERE event_name = 'Downloaded')::integer AS downloaded,
                  COUNT(*) FILTER (WHERE event_name IN ('Ready', 'Installed'))::integer AS installed,
                  COUNT(*) FILTER (WHERE event_name IN ('Applied', 'Success'))::integer AS success,
                  COUNT(*) FILTER (WHERE event_name = 'Failed')::integer AS failed
                FROM metric_event
                WHERE deployment_id = $1
                  AND emitted_at >= $10
                  AND emitted_at < $3
                  AND event_name = ANY($5::text[])
                  AND ${binaryVersionMatchSql("binary_version", "$6", "$7")}
                GROUP BY GROUPING SETS (
                  (date_trunc('day', emitted_at, 'UTC'), target_package_hash),
                  (date_trunc('day', emitted_at, 'UTC'))
                )
                UNION ALL
                SELECT
                  (folded_counts.day::timestamp AT TIME ZONE 'UTC') AS bucket_start,
                  folded_counts.target_package_hash,
                  folded_counts.is_total,
                  COALESCE(active.device_count, 0) AS active_devices,
                  folded_counts.downloaded,
                  folded_counts.installed,
                  folded_counts.success,
                  folded_counts.failed
                FROM folded_counts
                LEFT JOIN folded_active_devices active
                  ON active.day = folded_counts.day
                  AND active.scope = CASE WHEN folded_counts.is_total THEN 'deployment' ELSE 'package' END
                  AND active.target_package_hash IS NOT DISTINCT FROM folded_counts.target_package_hash
              ),
              bucketed AS MATERIALIZED (
                SELECT
                  bucket_start,
                  target_package_hash,
                  is_total,
                  SUM(active_devices)::integer AS active_devices,
                  SUM(downloaded)::integer AS downloaded,
                  SUM(installed)::integer AS installed,
                  SUM(success)::integer AS success,
                  SUM(failed)::integer AS failed
                FROM buckets_by_source
                GROUP BY bucket_start, target_package_hash, is_total
              ),
              ranked_hashes AS (
                SELECT
                  target_package_hash,
                  ROW_NUMBER() OVER (
                    ORDER BY
                      SUM(active_devices + downloaded + installed + success + failed) DESC,
                      target_package_hash ASC NULLS LAST
                  ) AS series_rank
                FROM bucketed
                WHERE NOT is_total
                GROUP BY target_package_hash
              )
              SELECT
                bucketed.active_devices,
                bucketed.bucket_start,
                bucketed.downloaded,
                bucketed.failed,
                bucketed.installed,
                bucketed.is_total,
                (SELECT COUNT(*) > $4 FROM ranked_hashes) AS series_truncated,
                bucketed.success,
                bucketed.target_package_hash
              FROM bucketed
              LEFT JOIN ranked_hashes
                ON NOT bucketed.is_total
                AND bucketed.target_package_hash IS NOT DISTINCT FROM ranked_hashes.target_package_hash
              WHERE bucketed.is_total OR ranked_hashes.series_rank <= $4
              ORDER BY ranked_hashes.series_rank NULLS LAST, bucketed.bucket_start
            `,
            [
              deploymentId,
              range.from,
              end,
              range.seriesLimit,
              eventNames,
              ...binaryVersionFilterValues(range.binaryVersion),
              ...activeDeviceFilterKey(range.binaryVersion),
              rawFrom,
              provisional?.from ?? null,
              provisional?.through ?? null,
            ],
          );
          const binaryVersions = await client.query<{ binary_version: string }>(
            `
              SELECT binary_version
              FROM metric_event
              WHERE deployment_id = $1
                AND emitted_at >= $5
                AND emitted_at < $3
                AND binary_version IS NOT NULL
                AND event_name = ANY($4::text[])
              UNION
              SELECT binary_version
              FROM metric_event_daily_count
              WHERE deployment_id = $1
                AND day >= ($2::timestamptz AT TIME ZONE 'UTC')::date
                AND day < ($3::timestamptz AT TIME ZONE 'UTC')::date
                AND binary_version IS NOT NULL
              UNION
              SELECT binary_version
              FROM metric_event_provisional_daily_count
              WHERE deployment_id = $1
                AND day >= ($2::timestamptz AT TIME ZONE 'UTC')::date
                AND day < ($3::timestamptz AT TIME ZONE 'UTC')::date
                AND day >= $6::date
                AND day <= $7::date
                AND binary_version IS NOT NULL
            `,
            [
              deploymentId,
              range.from,
              end,
              eventNames,
              rawFrom,
              provisional?.from ?? null,
              provisional?.through ?? null,
            ],
          );
          return { binaryVersions, provisional, result };
        }),
      );

      const totals: TimeseriesBucketRow[] = [];
      const pointsByHash = new Map<string | null, TimeseriesBucketRow[]>();
      const seriesTruncated = result.rows[0]?.series_truncated ?? false;

      for (const row of result.rows) {
        const bucket: TimeseriesBucketRow = {
          activeDevices: row.active_devices,
          bucketStart: row.bucket_start,
          downloaded: row.downloaded,
          failed: row.failed,
          installed: row.installed,
          success: row.success,
        };

        if (row.is_total) {
          totals.push(bucket);
          continue;
        }

        const points = pointsByHash.get(row.target_package_hash);
        if (points) {
          points.push(bucket);
        } else {
          pointsByHash.set(row.target_package_hash, [bucket]);
        }
      }

      const series = [...pointsByHash.entries()].map(
        ([targetPackageHash, points]) => ({ points, targetPackageHash }),
      );

      return {
        binaryVersions: binaryVersions.rows.map((row) => row.binary_version),
        refreshedAt: provisional?.refreshedAt ?? null,
        series,
        seriesTruncated,
        totals,
      };
    },

    async listReleaseMetricsForDeployment(deploymentId, targetPackageHashes) {
      const uniqueHashes = [...new Set(targetPackageHashes)].filter(
        (hash): hash is string => hash !== null,
      );
      const metrics = new Map<string, ReleaseMetrics>();

      for (const hash of uniqueHashes) {
        // Fresh failure maps per entry — the shared constant's empty objects
        // must not be mutated through one deployment's breakdown.
        metrics.set(hash, {
          ...ZERO_RELEASE_METRICS,
          failureReasonDetailCounts: emptyRecord(),
          failureReasons: emptyRecord(),
          failureSubtypes: emptyRecord(),
        });
      }

      if (uniqueHashes.length === 0) {
        return metrics;
      }

      // Each query below reads raw and folded days in a single statement, for
      // the snapshot reason given in `listDeploymentTimeseries`.
      const result = await reads.query<{
        active: number;
        downloaded: number;
        failed: number;
        installed: number;
        success: number;
        target_package_hash: string;
      }>(
        `
          WITH counted AS (
            SELECT target_package_hash, event_name, COUNT(*) AS event_count
            FROM metric_event
            WHERE deployment_id = $1
              AND target_package_hash = ANY($2::text[])
            GROUP BY target_package_hash, event_name
            UNION ALL
            SELECT target_package_hash, event_name, event_count
            FROM metric_event_daily_count
            WHERE deployment_id = $1
              AND target_package_hash = ANY($2::text[])
          )
          SELECT
            target_package_hash,
            COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Active'), 0)::integer AS active,
            COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Downloaded'), 0)::integer AS downloaded,
            COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Failed'), 0)::integer AS failed,
            COALESCE(SUM(event_count) FILTER (WHERE event_name IN ('Ready', 'Installed')), 0)::integer AS installed,
            COALESCE(SUM(event_count) FILTER (WHERE event_name IN ('Applied', 'Success')), 0)::integer AS success
          FROM counted
          GROUP BY target_package_hash
        `,
        [deploymentId, uniqueHashes],
      );

      for (const row of result.rows) {
        metrics.set(row.target_package_hash, {
          active: row.active,
          downloaded: row.downloaded,
          failed: row.failed,
          failureReasonDetailCounts: emptyRecord(),
          failureReasons: emptyRecord(),
          failureSubtypes: emptyRecord(),
          installed: row.installed,
          success: row.success,
        });
      }

      // `detail_count` and `subtype` ride along in one query with the reason
      // counts so `sum(failureSubtypes[reason]) <= failureReasons[reason]` and
      // `failureReasonDetailCounts[reason] <= failureReasons[reason]` hold on
      // a single snapshot. The dashboard needs `detail_count` to decide
      // whether a reason row is worth opening: a reason no device ever sent a
      // payload for has nothing behind it, and offering a drill-down into an
      // empty dialog is a dead end. A failure counts as detailed when its
      // payload carried a code, message, or exit reason, the fields the
      // drill-down shows. That is every payload the contract allows, and it is
      // what the folded rows still record.
      const reasons = await reads.query<{
        count: number;
        detail_count: number;
        reason: string;
        subtype: string | null;
        target_package_hash: string;
      }>(
        `
          WITH counted AS (
            SELECT
              target_package_hash,
              COALESCE(NULLIF(attributes ->> 'reason', ''), 'unknown') AS reason,
              ${FAILURE_SUBTYPE_EXPR_SQL} AS subtype,
              COUNT(*) AS event_count,
              COUNT(*) FILTER (
                WHERE COALESCE(
                  NULLIF(failure_payload ->> 'code', ''),
                  NULLIF(failure_payload ->> 'message', ''),
                  NULLIF(failure_payload ->> 'android_previous_process_exit', '')
                ) IS NOT NULL
              ) AS detail_count
            FROM metric_event
            WHERE deployment_id = $1
              AND target_package_hash = ANY($2::text[])
              AND event_name = 'Failed'
            GROUP BY 1, 2, 3
            UNION ALL
            SELECT
              target_package_hash,
              reason,
              subtype,
              event_count,
              CASE WHEN COALESCE(code, message, exit_reason) IS NOT NULL THEN event_count ELSE 0 END
            FROM metric_failure_daily_count
            WHERE deployment_id = $1
              AND target_package_hash = ANY($2::text[])
          )
          SELECT
            target_package_hash,
            reason,
            subtype,
            SUM(event_count)::integer AS count,
            SUM(detail_count)::integer AS detail_count
          FROM counted
          GROUP BY target_package_hash, reason, subtype
        `,
        [deploymentId, uniqueHashes],
      );

      for (const row of reasons.rows) {
        const entry = metrics.get(row.target_package_hash);
        if (!entry) {
          continue;
        }
        entry.failureReasons[row.reason] =
          (entry.failureReasons[row.reason] ?? 0) + row.count;
        if (row.detail_count > 0) {
          entry.failureReasonDetailCounts[row.reason] =
            (entry.failureReasonDetailCounts[row.reason] ?? 0) + row.detail_count;
        }
        if (row.subtype !== null) {
          let bySubtype = entry.failureSubtypes[row.reason];
          if (!bySubtype) {
            bySubtype = emptyRecord();
            entry.failureSubtypes[row.reason] = bySubtype;
          }
          bySubtype[row.subtype] = (bySubtype[row.subtype] ?? 0) + row.count;
        }
      }

      return metrics;
    },

    async listReleaseMetricsByBinaryVersion(deploymentId, targetPackageHash) {
      const result = await reads.query<{
        binary_version: string | null;
        downloaded: number;
        failed: number;
        installed: number;
        success: number;
      }>(
        `
          WITH counted AS (
            SELECT binary_version, event_name, COUNT(*) AS event_count
            FROM metric_event
            WHERE deployment_id = $1
              AND target_package_hash = $2
              AND event_name IN ('Downloaded', 'Ready', 'Installed', 'Applied', 'Success', 'Failed')
            GROUP BY binary_version, event_name
            UNION ALL
            SELECT binary_version, event_name, event_count
            FROM metric_event_daily_count
            WHERE deployment_id = $1
              AND target_package_hash = $2
              AND event_name IN ('Downloaded', 'Ready', 'Applied', 'Failed')
          )
          SELECT
            binary_version,
            COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Downloaded'), 0)::integer AS downloaded,
            COALESCE(SUM(event_count) FILTER (WHERE event_name = 'Failed'), 0)::integer AS failed,
            COALESCE(SUM(event_count) FILTER (WHERE event_name IN ('Ready', 'Installed')), 0)::integer AS installed,
            COALESCE(SUM(event_count) FILTER (WHERE event_name IN ('Applied', 'Success')), 0)::integer AS success
          FROM counted
          GROUP BY binary_version
        `,
        [deploymentId, targetPackageHash],
      );

      return result.rows.map((row) => ({
        binaryVersion: row.binary_version,
        downloaded: row.downloaded,
        failed: row.failed,
        installed: row.installed,
        success: row.success,
      }));
    },

    async listFailureCodes(deploymentId, options) {
      // Whole list, not a page. The value space is the enumerable set of HTTP
      // statuses plus two sentinels, so this is bounded by the payload
      // contract rather than by how much data the deployment has accumulated —
      // the same reason the reason counts it drills into are returned whole.
      const values: unknown[] = [];
      const bind = (value: unknown): string => `$${String(values.push(value))}`;
      const deployment = bind(deploymentId);
      const reason = bind(options.reason);
      const hashes = hashPredicate(options.targetPackageHashes, bind);

      const result = await reads.query<{
        code: string | null;
        code_count: number;
        first_seen_at: Date;
        last_seen_at: Date;
      }>(
        `
          WITH counted AS (
            SELECT
              NULLIF(failure_payload ->> 'code', '') AS code,
              COUNT(*) AS event_count,
              MIN(emitted_at) AS first_seen_at,
              MAX(emitted_at) AS last_seen_at
            FROM metric_event
            WHERE deployment_id = ${deployment}
              AND event_name = 'Failed'
              AND COALESCE(NULLIF(attributes ->> 'reason', ''), 'unknown') = ${reason}
              ${hashes ?? ""}
            GROUP BY 1
            UNION ALL
            SELECT code, event_count, first_seen_at, last_seen_at
            FROM metric_failure_daily_count
            WHERE deployment_id = ${deployment}
              AND reason = ${reason}
              ${hashes ?? ""}
          )
          SELECT
            code,
            SUM(event_count)::integer AS code_count,
            MIN(first_seen_at) AS first_seen_at,
            MAX(last_seen_at) AS last_seen_at
          FROM counted
          GROUP BY code
          ORDER BY code_count DESC, code ASC NULLS LAST
        `,
        values,
      );

      return {
        codes: result.rows.map((row) => ({
          code: row.code,
          count: row.code_count,
          firstSeenAt: row.first_seen_at,
          lastSeenAt: row.last_seen_at,
        })),
      };
    },

    async listFailureDistribution(deploymentId, options) {
      // One pass over the bucket yields both distributions and the bucket
      // total: GROUPING SETS lets a single scan feed three independent
      // groupings, where three queries would each re-read the same rows.
      // The bucket is the retained raw rows plus the folded daily counts, in
      // one statement as in `listFailureCodes`, so `total` equals that code's
      // count and is the denominator of every entry's share.
      //
      // Ranking happens in SQL so only the surviving rows cross the wire. The
      // bucket can hold tens of thousands of events; what leaves PostgreSQL is
      // two capped axes plus one total row.
      const bucket = failureBucketClauses(deploymentId, options);
      const limit = bucket.bind(options.limit);
      const result = await reads.query<{
        entry_count: number;
        exit_reason: string | null;
        is_total: boolean;
        message: string | null;
      }>(
        `
          WITH matched AS (
            SELECT
              NULLIF(failure_payload ->> 'message', '') AS message,
              NULLIF(failure_payload ->> 'android_previous_process_exit', '')
                AS exit_reason,
              COUNT(*) AS event_count
            FROM metric_event
            ${bucket.where}
            GROUP BY 1, 2
            UNION ALL
            SELECT message, exit_reason, event_count
            FROM metric_failure_daily_count
            ${bucket.foldedWhere}
          ),
          grouped AS (
            SELECT
              message,
              exit_reason,
              GROUPING(message, exit_reason) = 3 AS is_total,
              COALESCE(SUM(event_count), 0)::integer AS entry_count
            FROM matched
            GROUP BY GROUPING SETS ((message), (exit_reason), ())
          ),
          ranked AS (
            SELECT
              entry_count,
              exit_reason,
              is_total,
              message,
              ROW_NUMBER() OVER (
                PARTITION BY is_total, (message IS NULL)
                ORDER BY entry_count DESC, COALESCE(message, exit_reason) ASC
              )::integer AS rank_in_axis
            FROM grouped
            WHERE is_total OR COALESCE(message, exit_reason) IS NOT NULL
          )
          SELECT
            entry_count,
            exit_reason,
            is_total,
            message
          FROM ranked
          WHERE is_total OR rank_in_axis <= ${limit}
          ORDER BY is_total, (message IS NULL), rank_in_axis
        `,
        bucket.values,
      );

      const exitReasons: FailureDistributionEntry[] = [];
      const messages: FailureDistributionEntry[] = [];
      let total = 0;

      for (const row of result.rows) {
        if (row.is_total) {
          total = row.entry_count;
          continue;
        }
        if (row.message !== null) {
          messages.push({ count: row.entry_count, value: row.message });
        } else if (row.exit_reason !== null) {
          exitReasons.push({ count: row.entry_count, value: row.exit_reason });
        }
      }

      return { exitReasons, messages, total };
    },

    async listFailureEvents(deploymentId, options) {
      // Keyset, not offset: `metric_event` is written continuously, so an
      // offset shifts under the reader between requests and the feed would
      // repeat or skip rows. `(emitted_at, id)` is unique because `id` is the
      // primary key, which is what makes the boundary total rather than merely
      // usually-total.
      //
      // One row beyond the page is requested so the cursor is only issued when
      // a next page genuinely exists.
      const cursor = decodeFailureEventCursor(options.cursor);
      const bucket = failureBucketClauses(deploymentId, options);
      const cursorAt = bucket.bind(cursor?.emittedAt ?? null);
      const cursorId = bucket.bind(cursor?.id ?? null);
      const limit = bucket.bind(options.limit + 1);

      const result = await reads.query<MetricEventRow>(
        `
          SELECT id, emitted_at, device_id, failure_payload
          FROM metric_event
          ${bucket.where}
            AND (
              ${cursorAt}::timestamptz IS NULL
              OR (emitted_at, id) < (${cursorAt}::timestamptz, ${cursorId}::text)
            )
          ORDER BY emitted_at DESC, id DESC
          LIMIT ${limit}
        `,
        bucket.values,
      );

      const page = result.rows.slice(0, options.limit);
      const last = page[page.length - 1];

      return {
        events: page.map((row) => ({
          androidPreviousProcessExit: failurePayloadString(
            row.failure_payload,
            "android_previous_process_exit",
          ),
          deviceId: row.device_id,
          emittedAt: row.emitted_at,
          id: row.id,
          message: failurePayloadString(row.failure_payload, "message"),
        })),
        nextCursor:
          result.rows.length > options.limit && last
            ? encodeFailureEventCursor(last.emitted_at, last.id)
            : null,
      };
    },
  };
}

/**
 * A raw patch download with no running package was diffed from the embedded
 * bundle; folded rows from before `patch_base` existed count as from a release.
 */
async function countDownloadsByDeliveryType(
  client: Queryable,
  deploymentId: DeploymentId,
  targetPackageHash: string | null,
): Promise<{ embeddedPatch: number; fullBundle: number; patch: number }> {
  if (targetPackageHash === null) {
    return { embeddedPatch: 0, fullBundle: 0, patch: 0 };
  }

  const result = await client.query<{
    embedded_patch: number;
    full_bundle: number;
    patch: number;
  }>(
    `
      WITH counted AS (
        SELECT
          attributes ->> 'delivery_type' AS delivery_type,
          NULLIF(running_package_hash, '') IS NULL AS from_embedded,
          COUNT(*) AS event_count
        FROM metric_event
        WHERE deployment_id = $1
          AND target_package_hash = $2
          AND event_name = 'Downloaded'
        GROUP BY 1, 2
        UNION ALL
        SELECT delivery_type, patch_base = 'embedded', event_count
        FROM metric_event_daily_count
        WHERE deployment_id = $1
          AND target_package_hash = $2
          AND event_name = 'Downloaded'
      )
      SELECT
        COALESCE(SUM(event_count) FILTER (WHERE delivery_type = 'full_bundle'), 0)::integer AS full_bundle,
        COALESCE(SUM(event_count) FILTER (WHERE delivery_type = 'patch' AND from_embedded IS NOT TRUE), 0)::integer AS patch,
        COALESCE(SUM(event_count) FILTER (WHERE delivery_type = 'patch' AND from_embedded), 0)::integer AS embedded_patch
      FROM counted
    `,
    [deploymentId, targetPackageHash],
  );

  const row = result.rows[0];
  return {
    embeddedPatch: row?.embedded_patch ?? 0,
    fullBundle: row?.full_bundle ?? 0,
    patch: row?.patch ?? 0,
  };
}

async function loadReleaseArtifactSizes(
  client: Queryable,
  input: ReleaseDeliveryLookup,
): Promise<{
  fullBundleSize: number | null;
  patchSizes: Map<string, number>;
}> {
  const result = await client.query<{
    artifact_type: "bundle" | "patch";
    file_size: string | number | null;
    from_package_hash: string | null;
  }>(
    `
      SELECT
        artifact_type,
        file_size,
        metadata ->> 'fromPackageHash' AS from_package_hash
      FROM release_artifact
      WHERE release_id = $1
        AND artifact_type IN ('bundle', 'patch')
        AND (
          artifact_type = 'bundle'
          OR (
            metadata ->> 'binaryVersion' = $2
            AND metadata ->> 'toPackageHash' = $3
          )
        )
    `,
    [input.releaseId, input.targetBinaryVersion, input.targetPackageHash],
  );

  let fullBundleSize: number | null = null;
  const patchSizes = new Map<string, number>();

  for (const row of result.rows) {
    const sizeBytes = readByteCount(row.file_size);
    if (row.artifact_type === "bundle") {
      if (fullBundleSize === null || (sizeBytes !== null && sizeBytes > fullBundleSize)) {
        fullBundleSize = sizeBytes;
      }
      continue;
    }

    if (row.from_package_hash !== null && sizeBytes !== null) {
      patchSizes.set(row.from_package_hash, sizeBytes);
    }
  }

  return { fullBundleSize, patchSizes };
}

/**
 * The embedded hashes of the release's binary version, most relevant first:
 * the registered baseline, then every hash that has had a manifest, newest
 * first.
 */
async function listEmbeddedPackageHashes(
  client: Queryable,
  input: ReleaseDeliveryLookup,
): Promise<string[]> {
  const result = await client.query<{ package_hash: string }>(
    `
      SELECT package_hash
      FROM (
        SELECT embedded_package_hash AS package_hash, 0 AS rank, NULL::timestamptz AS created_at
        FROM binary_version_fingerprint
        WHERE deployment_id = $1
          AND binary_version = $2
          AND embedded_package_hash IS NOT NULL
        UNION ALL
        SELECT package_hash, 1, created_at
        FROM binary_version_embedded_hash
        WHERE deployment_id = $1
          AND binary_version = $2
      ) AS candidate
      ORDER BY rank, created_at DESC, package_hash
    `,
    [input.deploymentId, input.targetBinaryVersion],
  );

  return result.rows.map((row) => row.package_hash);
}

async function findPreviousReleaseJump(
  client: Queryable,
  input: ReleaseDeliveryLookup,
): Promise<{ releaseLabel: string; targetPackageHash: string } | null> {
  const result = await client.query<{
    release_label: string;
    target_package_hash: string;
  }>(
    `
      SELECT r.release_label, r.target_package_hash
      FROM release r
      WHERE r.deployment_id = $1
        AND r.status = 'published'
        AND (r.created_at, r.id) < ($3, $4)
        AND r.target_package_hash IS NOT NULL
        AND r.target_package_hash IS DISTINCT FROM $5
        AND EXISTS (
          SELECT 1
          FROM release_target rt
          WHERE rt.release_id = r.id
            AND rt.binary_version = $2
            AND rt.status = 'active'
            AND rt.reconcile_generation = (
              SELECT MAX(latest.reconcile_generation)
              FROM release_target latest
              WHERE latest.release_id = r.id
                AND latest.status = 'active'
            )
        )
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 1
    `,
    [
      input.deploymentId,
      input.targetBinaryVersion,
      input.createdAt,
      input.releaseId,
      input.targetPackageHash,
    ],
  );

  const row = result.rows[0];
  return row
    ? {
        releaseLabel: row.release_label,
        targetPackageHash: row.target_package_hash,
      }
    : null;
}

function readByteCount(value: string | number | null): number | null {
  if (value === null) {
    return null;
  }

  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Builds the `WHERE` clause selecting one `payload.code` bucket, plus the
 * bound values it needs. `foldedWhere` selects the same bucket in
 * `metric_failure_daily_count`, over the same bound values.
 *
 * Parameter positions are assigned as placeholders are emitted rather than
 * written out, because the clause has a variable number of them: the no-code
 * bucket binds no `code` value at all. Hard-coding `$3`, `$4` … silently
 * shifts every later placeholder by one whenever that happens.
 *
 * The `code` match is branched rather than written as `IS NOT DISTINCT FROM`.
 * NULL is a real bucket — failures whose payload carried no code — but that
 * operator cannot use a btree index, so covering both cases with it would
 * forfeit `idx_metric_event_failure_feed` on every query. `IS NULL` and `=`
 * are both indexable.
 */
function failureBucketClauses(
  deploymentId: DeploymentId,
  options: { code: string | null; reason: string } & {
    targetPackageHashes: readonly string[] | null;
  },
): {
  bind: (value: unknown) => string;
  foldedWhere: string;
  values: unknown[];
  where: string;
} {
  const values: unknown[] = [];
  const bind = (value: unknown): string => `$${String(values.push(value))}`;

  const deployment = bind(deploymentId);
  const reason = bind(options.reason);
  const codeValue = options.code === null ? null : bind(options.code);
  const code =
    codeValue === null
      ? "NULLIF(failure_payload ->> 'code', '') IS NULL"
      : `NULLIF(failure_payload ->> 'code', '') = ${codeValue}`;
  const foldedCode = codeValue === null ? "code IS NULL" : `code = ${codeValue}`;
  const hashes = hashPredicate(options.targetPackageHashes, bind);

  return {
    bind,
    foldedWhere: `
      WHERE deployment_id = ${deployment}
        AND reason = ${reason}
        AND ${foldedCode}
        ${hashes ?? ""}
    `,
    values,
    where: `
      WHERE deployment_id = ${deployment}
        AND event_name = 'Failed'
        AND COALESCE(NULLIF(attributes ->> 'reason', ''), 'unknown') = ${reason}
        AND ${code}
        ${hashes ?? ""}
    `,
  };
}

/**
 * SQL for the `target_package_hash` restriction, or `null` when the scope
 * covers every hash.
 *
 * Written as a plain equality for the single-hash case, which is the only one
 * that occurs: a release scopes to its own hash, a deployment scopes to none.
 * The hash is not part of `idx_metric_event_failure_feed`, so it is evaluated
 * as a per-row `Filter` whichever form it takes — the plan and the number of
 * rows read are identical either way. What changes is the cost of testing one
 * row: `= ANY(array)` deconstructs an array and loops over it, while `=` is a
 * single comparison. That difference is invisible on the event feed, which
 * stops after 25 matches, and adds up on the aggregates, which scan the whole
 * reason. Measured over 62,500 rows: 37.7 ms as `($n IS NULL OR hash =
 * ANY($n))`, 19.6 ms as `hash = $n`.
 *
 * The `IS NULL OR` wrapper itself is free — the planner folds the branch away
 * once it knows the array is not null — but it forces the `ANY` form on the
 * remaining branch, which is the part that costs.
 */
function hashPredicate(
  hashes: readonly string[] | null,
  bind: (value: unknown) => string,
): string | null {
  if (hashes === null) {
    return null;
  }

  // A release whose bundle has not finished processing has no hash yet — the
  // worker fills it in after computing it — so nothing can be attributed to
  // it. Matching nothing is the correct answer; falling through to an
  // unrestricted scan would report the whole deployment's failures as this
  // release's.
  if (hashes.length === 0) {
    return "AND false";
  }

  const [only] = hashes;
  return hashes.length === 1 && only !== undefined
    ? `AND target_package_hash = ${bind(only)}`
    : `AND target_package_hash = ANY(${bind([...hashes])}::text[])`;
}

/** Reads one string field out of a decoded payload, treating "" as absent. */
function failurePayloadString(
  payload: Record<string, unknown> | null,
  field: string,
): string | null {
  const value = payload?.[field];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The keyset cursor: `emitted_at` and `id` joined by a tab.
 *
 * A tab cannot appear in either half — `emitted_at` serializes as ISO 8601 and
 * `id` is a generated identifier — so the split is unambiguous without
 * escaping. It is opaque to the client, which only ever echoes it back.
 */
function encodeFailureEventCursor(emittedAt: Date, id: string): string {
  return `${emittedAt.toISOString()}\t${id}`;
}

function decodeFailureEventCursor(
  cursor: string | null,
): { emittedAt: Date; id: string } | null {
  if (cursor === null) {
    return null;
  }

  const separator = cursor.indexOf("\t");
  if (separator === -1) {
    return null;
  }

  const emittedAt = new Date(cursor.slice(0, separator));
  const id = cursor.slice(separator + 1);
  // A cursor that does not parse restarts the feed rather than failing it: it
  // can only come from a client echoing something it was never given, and a
  // corrupt scroll position is not worth an error page.
  return Number.isNaN(emittedAt.getTime()) || id.length === 0
    ? null
    : { emittedAt, id };
}

/**
 * Stores the events of one ingest request and reports one result per input,
 * in input order. Events that pass the date checks go through `batcher`,
 * which may write them together with other requests' events.
 */
async function persistMetricEvents(
  batcher: MetricEventBatcher,
  inputs: readonly PersistMetricEventInput[],
): Promise<PersistMetricEventResult[]> {
  const refused = inputs.map((input): PersistMetricEventResult | null => {
    if (isFutureMetricEvent(input.emittedAt, input.receivedAt)) {
      return { outcome: "future" };
    }
    // Judged from the date alone, with no watermark read or lock: a day
    // accepted here cannot be folded before this insert commits
    // (`isExpiredMetricEvent`).
    return isExpiredMetricEvent(input.emittedAt, input.receivedAt)
      ? { outcome: "expired" }
      : null;
  });

  const stored = await batcher.submit(
    inputs.filter((_, index) => refused[index] === null),
  );
  let storedIndex = 0;
  return refused.map(
    (result) => result ?? requireRow(stored[storedIndex++], "metric_event"),
  );
}

/**
 * Takes the failure-supersession lock of every device and package among the
 * rows, in key order so that two writes locking the same pairs cannot
 * deadlock. The key is only ever hashed, so a collision costs nothing but an
 * unrelated device waiting its turn.
 */
const LOCK_OUTCOME_SCOPES_SQL = `
  WITH keys AS MATERIALIZED (
    SELECT DISTINCT hashtextextended(
      deployment.id || chr(10) || e.device_id || chr(10) || e.target_package_hash,
      0
    ) AS key
    FROM jsonb_to_recordset($1::jsonb) AS e(
      deployment_key TEXT,
      device_id TEXT,
      target_package_hash TEXT
    )
    JOIN deployment ON deployment.deployment_key = e.deployment_key
    ORDER BY key
  )
  SELECT pg_advisory_xact_lock(key) FROM keys
`;

const SUPERSESSION_CTES_SQL = `
  applied AS (
    SELECT DISTINCT deployment_id, device_id, target_package_hash
    FROM chosen
    WHERE event_name = 'Applied'
      AND deployment_id IS NOT NULL
      AND target_package_hash IS NOT NULL
  ),
  removed AS (
    DELETE FROM metric_event
    USING applied
    WHERE metric_event.deployment_id = applied.deployment_id
      AND metric_event.device_id = applied.device_id
      AND metric_event.target_package_hash = applied.target_package_hash
      AND metric_event.target_package_hash IS NOT NULL
      AND metric_event.event_name = 'Failed'
  ),
  superseded AS (
    SELECT chosen.event_id
    FROM chosen
    WHERE chosen.event_name = 'Failed'
      AND chosen.target_package_hash IS NOT NULL
      AND (
        EXISTS (
          SELECT 1
          FROM applied
          WHERE applied.deployment_id = chosen.deployment_id
            AND applied.device_id = chosen.device_id
            AND applied.target_package_hash = chosen.target_package_hash
        )
        OR EXISTS (
          SELECT 1
          FROM metric_event
          WHERE metric_event.deployment_id = chosen.deployment_id
            AND metric_event.device_id = chosen.device_id
            AND metric_event.target_package_hash = chosen.target_package_hash
            AND metric_event.target_package_hash IS NOT NULL
            AND metric_event.event_name IN ('Applied', 'Success')
        )
      )
  ),
`;

/**
 * The ingest statement. Without `supersession` it leaves out the failure
 * supersession steps, which a write carrying no `Failed` or `Applied` for a
 * package does not need: most writes are such, and planning the steps costs
 * each of them more than the insert itself.
 *
 * `chosen` is the row that stands for each `event_id`: the first one whose
 * deployment exists, so an occurrence with an unknown key cannot shadow a
 * valid one from another request. Rows go in by `event_id`, the same order in
 * every write, so two writes carrying the same retransmitted events cannot
 * deadlock on the unique index.
 */
function writeMetricEventsSql(supersession: boolean): string {
  return `
  WITH input AS (
    SELECT
      e.*,
      deployment.id AS deployment_id,
      deployment.team_id,
      deployment.app_id
    FROM jsonb_to_recordset($1::jsonb) AS e(
      ordinal INT,
      id TEXT,
      event_id TEXT,
      event_name TEXT,
      emitted_at TIMESTAMPTZ,
      deployment_key TEXT,
      binary_version TEXT,
      running_package_hash TEXT,
      target_package_hash TEXT,
      device_id TEXT,
      platform TEXT,
      attributes JSONB,
      failure_payload JSONB
    )
    LEFT JOIN deployment ON deployment.deployment_key = e.deployment_key
  ),
  chosen AS (
    SELECT DISTINCT ON (event_id) *
    FROM input
    WHERE deployment_id IS NOT NULL
    ORDER BY event_id, ordinal
  ),
  ${supersession ? SUPERSESSION_CTES_SQL : ""}
  inserted AS (
    INSERT INTO metric_event (
      id,
      event_id,
      event_name,
      emitted_at,
      team_id,
      app_id,
      deployment_id,
      deployment_key,
      binary_version,
      running_package_hash,
      target_package_hash,
      device_id,
      platform,
      attributes,
      failure_payload,
      created_at
    )
    SELECT
      chosen.id,
      chosen.event_id,
      chosen.event_name,
      chosen.emitted_at,
      chosen.team_id,
      chosen.app_id,
      chosen.deployment_id,
      chosen.deployment_key,
      chosen.binary_version,
      chosen.running_package_hash,
      chosen.target_package_hash,
      chosen.device_id,
      chosen.platform,
      chosen.attributes,
      chosen.failure_payload,
      NOW()
    FROM chosen
    ${supersession ? "WHERE NOT EXISTS (SELECT 1 FROM superseded WHERE superseded.event_id = chosen.event_id)" : ""}
    ORDER BY chosen.event_id
    ON CONFLICT (event_id) DO NOTHING
    RETURNING event_id
  )
  SELECT
    input.ordinal,
    input.deployment_id IS NOT NULL AS deployment_found,
    ${supersession ? "superseded.event_id IS NOT NULL" : "FALSE"} AS superseded,
    inserted.event_id IS NOT NULL AND chosen.ordinal = input.ordinal AS created
  FROM input
  LEFT JOIN chosen ON chosen.event_id = input.event_id
  ${supersession ? "LEFT JOIN superseded ON superseded.event_id = input.event_id" : ""}
  LEFT JOIN inserted ON inserted.event_id = input.event_id
`;
}

const WRITE_METRIC_EVENTS_SQL = writeMetricEventsSql(false);
const WRITE_OUTCOME_METRIC_EVENTS_SQL = writeMetricEventsSql(true);

/**
 * Writes the events in one statement, which also resolves each deployment
 * key, and reports one result per input, in input order: one round trip and
 * one commit however many events it carries. An `event_id` an earlier
 * delivery already stored, or a later occurrence of one repeated within
 * `inputs`, is a `duplicate`.
 *
 * The statement applies failure supersession (server tech spec §Metrics
 * Service → Failure Supersession). A device that reports `Applied` for a
 * package got there in the end, so the `Failed` events it reported for that
 * package on the way were transient and are removed rather than left to count
 * against the release forever; a folded one is only a count by now and stays
 * counted. A device does not fail an update it has already confirmed, so a
 * `Failed` for a package the device has an `Applied` for, stored or in the
 * same write, is not stored: it arrived late because the client flushes and
 * retries in batches, or is a retransmission of one the `Applied` deleted.
 *
 * A write that carries a `Failed` or `Applied` for a package runs in a
 * transaction that first locks each such device and package. Without the
 * lock, under READ COMMITTED, a `Failed` whose check ran before the `Applied`
 * committed and whose insert ran after the `Applied`'s DELETE would slip
 * through both and stick.
 *
 * A fold deleting a day whose `Failed` rows the DELETE here is also taking can
 * still deadlock with it. PostgreSQL then aborts one side, and the client's
 * retry or the next fold run repeats it.
 */
async function writeMetricEvents(
  pool: DatabasePool | Pool,
  inputs: readonly PersistMetricEventInput[],
): Promise<PersistMetricEventResult[]> {
  const rows = inputs.map((input, ordinal) => ({
    attributes: input.attributes,
    binary_version: input.binaryVersion,
    deployment_key: input.deploymentKey,
    device_id: input.deviceId,
    emitted_at: input.emittedAt,
    event_id: input.eventId,
    event_name: input.eventName,
    failure_payload: input.failurePayload,
    id: input.id,
    ordinal,
    platform: input.platform,
    running_package_hash: input.runningPackageHash,
    target_package_hash: input.targetPackageHash,
  }));
  const outcomeScopes = inputs
    .filter(
      (input) =>
        input.targetPackageHash !== null &&
        (input.eventName === "Failed" || input.eventName === "Applied"),
    )
    .map((input) => ({
      deployment_key: input.deploymentKey,
      device_id: input.deviceId,
      target_package_hash: input.targetPackageHash,
    }));

  const write = (client: Queryable, sql: string) =>
    client.query<{
      created: boolean;
      deployment_found: boolean;
      ordinal: number;
      superseded: boolean;
    }>(sql, [JSON.stringify(rows)]);
  const stored =
    outcomeScopes.length === 0
      ? await write(pool, WRITE_METRIC_EVENTS_SQL)
      : await withTransaction(pool, async (client) => {
          await client.query(LOCK_OUTCOME_SCOPES_SQL, [
            JSON.stringify(outcomeScopes),
          ]);
          return write(client, WRITE_OUTCOME_METRIC_EVENTS_SQL);
        });

  const storedByOrdinal = new Map(stored.rows.map((row) => [row.ordinal, row]));
  return inputs.map((_, ordinal) => {
    const row = requireRow(storedByOrdinal.get(ordinal), "metric_event");
    if (!row.deployment_found) {
      return { outcome: "not_found", reason: "deployment_not_found" };
    }
    if (row.superseded) {
      return { outcome: "superseded" };
    }
    return { outcome: row.created ? "created" : "duplicate" };
  });
}

/**
 * True for the PostgreSQL errors a statement's own rows cause: data
 * exceptions (class 22), constraint violations (23) and program limits such
 * as an index entry too large (54). Anything else, a timeout or a lost
 * connection, says nothing about the rows.
 */
function isDataError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^(22|23|54)/.test(code);
}

function requireRow<T>(row: T | undefined, tableName: string): T {
  if (!row) {
    throw new Error(`Expected ${tableName} row to exist`);
  }

  return row;
}
