import type { SqlMigration } from "./index";

/**
 * Decode once on ingest so one malformed payload cannot break a deployment-wide query. Older
 * events lack payloads and need no backfill.
 */
export const metricEventFailurePayloadMigration: SqlMigration = {
  name: "0013_metric_event_failure_payload",
  sql: `
    ALTER TABLE metric_event
      ADD COLUMN failure_payload JSONB;
  `,
};
