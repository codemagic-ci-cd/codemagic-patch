import type { SqlMigration } from "./index";

/**
 * Records what a `Downloaded` patch was diffed from in the daily aggregates:
 * `embedded` when the device ran no OTA package (no `running_package_hash`),
 * `release` otherwise, NULL on every other row. Rows folded before this
 * migration stay NULL and read as `release`: no device patched from its
 * embedded bundle before the server diffed from it.
 */
export const metricPatchBaseMigration: SqlMigration = {
  name: "0029_metric_patch_base",
  sql: `
    -- The provisional table first: a wait behind its refresh then holds no
    -- lock on metric_event_daily_count, which every metric read uses.
    ALTER TABLE metric_event_provisional_daily_count
      ADD COLUMN patch_base TEXT;
    ALTER TABLE metric_event_daily_count
      ADD COLUMN patch_base TEXT;
  `,
};
