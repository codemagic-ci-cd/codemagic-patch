/**
 * The daily aggregation the fold writes, split from where its rows come from
 * so the same SQL can aggregate one deployment's day into other tables.
 *
 * A statement defines a CTE named `METRIC_DAY_SOURCE` (`day_events`) with the
 * columns of `METRIC_DAY_SOURCE_COLUMNS_SQL`, follows it with
 * `metricDayAggregationCtes(...)`, and ends with a SELECT of its own. `$1` is
 * 00:00Z of the UTC day in every statement: the aggregates are dated with it.
 */

/** Name of the CTE the aggregation CTEs read. */
export const METRIC_DAY_SOURCE = "day_events";

/**
 * Every event name stored in `metric_event`, the historical `Installed` and
 * `Success` included.
 */
export const STORED_METRIC_EVENT_NAMES = [
  "Downloaded",
  "Ready",
  "Installed",
  "Applied",
  "Success",
  "Failed",
  "Active",
] as const;

/** Maximum accepted UTF-8 byte length for `attributes.failure_subtype`. */
export const FAILURE_SUBTYPE_MAX_BYTES = 64;

/**
 * Normalizes `attributes.failure_subtype` on a `Failed` event: open string
 * capped at 64 UTF-8 bytes; absent, non-string, empty, or oversized values
 * become NULL. Shared between fold/provisional aggregations and raw reads.
 */
export const FAILURE_SUBTYPE_EXPR_SQL = `CASE WHEN jsonb_typeof(attributes -> 'failure_subtype') = 'string' AND NULLIF(attributes ->> 'failure_subtype', '') IS NOT NULL AND octet_length(attributes ->> 'failure_subtype') <= ${FAILURE_SUBTYPE_MAX_BYTES} THEN attributes ->> 'failure_subtype' END`;

/**
 * The source column contract, evaluated over raw `metric_event` columns:
 * `deployment_id`, `target_package_hash`, `binary_version`, `device_id`,
 * `emitted_at`, `event_name`, `delivery_type`, `patch_base`,
 * `failure_reason`, `failure_subtype`, `failure_code`, `failure_message`,
 * `failure_exit_reason`.
 *
 * `patch_base` says what a `Downloaded` patch was diffed from: `embedded`
 * when the device ran no OTA package, `release` otherwise.
 *
 * Historical `Installed`/`Success` come out as `Ready`/`Applied`, so the
 * aggregate side of every read can ignore the old names. The failure reason,
 * subtype, code, message, and exit-reason expressions match the raw reads in
 * `metricsRepository.ts`. The derived columns are NULL on events that do not
 * use them, which keeps a materialized source free of the jsonb columns.
 */
export const METRIC_DAY_SOURCE_COLUMNS_SQL = `
  deployment_id,
  target_package_hash,
  binary_version,
  device_id,
  emitted_at,
  CASE event_name
    WHEN 'Installed' THEN 'Ready'
    WHEN 'Success' THEN 'Applied'
    ELSE event_name
  END AS event_name,
  CASE WHEN event_name = 'Downloaded' THEN attributes ->> 'delivery_type' END AS delivery_type,
  CASE
    WHEN event_name <> 'Downloaded' OR attributes ->> 'delivery_type' IS DISTINCT FROM 'patch' THEN NULL
    WHEN NULLIF(running_package_hash, '') IS NULL THEN 'embedded'
    ELSE 'release'
  END AS patch_base,
  CASE WHEN event_name = 'Failed' THEN COALESCE(NULLIF(attributes ->> 'reason', ''), 'unknown') END AS failure_reason,
  CASE WHEN event_name = 'Failed' THEN ${FAILURE_SUBTYPE_EXPR_SQL} END AS failure_subtype,
  CASE WHEN event_name = 'Failed' THEN NULLIF(failure_payload ->> 'code', '') END AS failure_code,
  CASE WHEN event_name = 'Failed' THEN NULLIF(failure_payload ->> 'message', '') END AS failure_message,
  CASE WHEN event_name = 'Failed' THEN NULLIF(failure_payload ->> 'android_previous_process_exit', '') END AS failure_exit_reason
`;

/**
 * One deployment's raw rows of one UTC day: `$1` day start, `$2` next day
 * start, `$3` deployment id. Every predicate is an index condition of
 * `idx_metric_event_deployment (deployment_id, event_name, emitted_at)`.
 */
export const DEPLOYMENT_DAY_SOURCE_SQL = `
  SELECT ${METRIC_DAY_SOURCE_COLUMNS_SQL}
  FROM metric_event
  WHERE deployment_id = $3
    AND event_name IN (${STORED_METRIC_EVENT_NAMES.map((name) => `'${name}'`).join(", ")})
    AND emitted_at >= $1
    AND emitted_at < $2
`;

export interface MetricDayAggregateTables {
  /** Shaped like `metric_event_daily_count`. */
  eventCount: string;
  /** Shaped like `metric_active_device_daily_count`. */
  activeDeviceCount: string;
  /** Shaped like `metric_failure_daily_count`; omitted, failures are not aggregated. */
  failureCount?: string;
  /** Shaped like `metric_failure_provisional_daily_count`; omitted, failure summaries are not aggregated. */
  failureSummaryCount?: string;
}

/**
 * The aggregation CTEs, inserting the `day_events` rows into `tables`. Table
 * names are code constants and are interpolated as given.
 *
 * Message and exit reason are kept in the failure counts so the failure
 * distributions stay cumulative like the code counts they break down.
 *
 * Active devices are not additive, so each device is counted under every
 * key a timeseries filter can ask for: `all`, its `exact` version, and one
 * `prefix` per leading run of dot-separated components (`1`, `1.2`, `1.2.3`
 * for `1.2.3`). Those are exactly the prefixes `binaryVersionMatchSql`
 * matches the version against. GROUPING SETS yields the per-package and the
 * deployment-wide count in one pass, so a device active on several packages
 * that day, or seen under two versions, is still counted once per key. The
 * keys are compared in the C collation: these sorts are most of the
 * aggregation's time, byte comparison costs a fraction of the database
 * locale's, and a deterministic collation treats only identical bytes as
 * equal, so the same devices are counted.
 */
export function metricDayAggregationCtes(tables: MetricDayAggregateTables): string {
  const failureCte =
    tables.failureCount === undefined
      ? ""
      : `
  counted_failures AS (
    INSERT INTO ${tables.failureCount} (
      deployment_id,
      day,
      target_package_hash,
      reason,
      subtype,
      code,
      message,
      exit_reason,
      event_count,
      first_seen_at,
      last_seen_at
    )
    SELECT
      deployment_id,
      ($1::timestamptz AT TIME ZONE 'UTC')::date,
      target_package_hash,
      failure_reason,
      failure_subtype,
      failure_code,
      failure_message,
      failure_exit_reason,
      COUNT(*),
      MIN(emitted_at),
      MAX(emitted_at)
    FROM ${METRIC_DAY_SOURCE}
    WHERE event_name = 'Failed'
    GROUP BY deployment_id, target_package_hash, failure_reason, failure_subtype, failure_code, failure_message, failure_exit_reason
  ),`;

  const failureSummaryCte =
    tables.failureSummaryCount === undefined
      ? ""
      : `
  counted_failure_summaries AS (
    INSERT INTO ${tables.failureSummaryCount} (
      deployment_id,
      day,
      target_package_hash,
      reason,
      subtype,
      event_count
    )
    SELECT
      deployment_id,
      ($1::timestamptz AT TIME ZONE 'UTC')::date,
      target_package_hash,
      failure_reason,
      failure_subtype,
      COUNT(*)
    FROM ${METRIC_DAY_SOURCE}
    WHERE event_name = 'Failed'
    GROUP BY deployment_id, target_package_hash, failure_reason, failure_subtype
  ),`;

  return `
  counted AS (
    INSERT INTO ${tables.eventCount} (
      deployment_id,
      day,
      target_package_hash,
      binary_version,
      event_name,
      delivery_type,
      patch_base,
      event_count
    )
    SELECT
      deployment_id,
      ($1::timestamptz AT TIME ZONE 'UTC')::date,
      target_package_hash,
      binary_version,
      event_name,
      delivery_type,
      patch_base,
      COUNT(*)
    FROM ${METRIC_DAY_SOURCE}
    GROUP BY deployment_id, target_package_hash, binary_version, event_name, delivery_type, patch_base
  ),${failureCte}${failureSummaryCte}
  active_devices AS (
    SELECT DISTINCT
      deployment_id COLLATE "C" AS deployment_id,
      target_package_hash COLLATE "C" AS target_package_hash,
      binary_version COLLATE "C" AS binary_version,
      device_id COLLATE "C" AS device_id
    FROM ${METRIC_DAY_SOURCE}
    WHERE event_name = 'Active'
  ),
  active_device_keys AS (
    SELECT
      deployment_id,
      target_package_hash,
      device_id,
      'all' AS version_filter,
      '' AS version_value
    FROM active_devices
    UNION ALL
    SELECT deployment_id, target_package_hash, device_id, 'exact', binary_version
    FROM active_devices
    WHERE binary_version IS NOT NULL
    UNION ALL
    SELECT
      deployment_id,
      target_package_hash,
      device_id,
      'prefix',
      array_to_string((string_to_array(binary_version, '.'))[1:depth], '.')
    FROM active_devices
    CROSS JOIN LATERAL generate_series(
      1,
      cardinality(string_to_array(binary_version, '.'))
    ) AS depth
    WHERE binary_version IS NOT NULL
  ),
  counted_active_devices AS (
    INSERT INTO ${tables.activeDeviceCount} (
      deployment_id,
      day,
      scope,
      target_package_hash,
      version_filter,
      version_value,
      device_count
    )
    SELECT
      deployment_id,
      ($1::timestamptz AT TIME ZONE 'UTC')::date,
      CASE WHEN GROUPING(target_package_hash) = 1 THEN 'deployment' ELSE 'package' END,
      target_package_hash,
      version_filter,
      version_value,
      COUNT(DISTINCT device_id)
    FROM active_device_keys
    GROUP BY GROUPING SETS (
      (deployment_id, version_filter, version_value, target_package_hash),
      (deployment_id, version_filter, version_value)
    )
  )`;
}
