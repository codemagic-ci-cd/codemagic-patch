import type { SqlMigration } from "./index";

/**
 * Deployment queries lack a hash, while release queries need it as a leading filter. Keep
 * separate partial indexes and match the queries' JSON expressions exactly.
 */
export const metricEventFailureFeedMigration: SqlMigration = {
  name: "0014_metric_event_failure_feed",
  sql: `
    CREATE INDEX idx_metric_event_failure_feed
      ON metric_event (
        deployment_id,
        (COALESCE(NULLIF(attributes ->> 'reason', ''), 'unknown')),
        (NULLIF(failure_payload ->> 'code', '')),
        emitted_at DESC,
        id DESC
      )
      WHERE event_name = 'Failed';

    CREATE INDEX idx_metric_event_failure_feed_target
      ON metric_event (
        deployment_id,
        target_package_hash,
        (COALESCE(NULLIF(attributes ->> 'reason', ''), 'unknown')),
        (NULLIF(failure_payload ->> 'code', '')),
        emitted_at DESC,
        id DESC
      )
      WHERE event_name = 'Failed';
  `,
};
