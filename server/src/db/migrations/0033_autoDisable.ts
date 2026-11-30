import type { SqlMigration } from "./index";

/**
 * Opt-in auto-disable: a per-deployment policy, the rate and report count a
 * release was disabled at, and the `release.health_alert` dedup mark.
 */
export const autoDisableMigration: SqlMigration = {
  name: "0033_auto_disable",
  sql: `
    ALTER TABLE deployment
      ADD COLUMN auto_disable JSONB NOT NULL DEFAULT '{"enabled": false}';

    ALTER TABLE release
      ADD COLUMN auto_disabled_at TIMESTAMPTZ,
      ADD COLUMN auto_disabled_rate DOUBLE PRECISION,
      ADD COLUMN auto_disabled_reports INTEGER
        CHECK (auto_disabled_reports IS NULL OR auto_disabled_reports >= 0),
      ADD COLUMN auto_disable_alerted_at TIMESTAMPTZ;
  `,
};
