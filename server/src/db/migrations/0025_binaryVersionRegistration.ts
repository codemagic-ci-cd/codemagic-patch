import type { SqlMigration } from "./index";

/**
 * Adds binary version registration columns to `binary_version_fingerprint`,
 * records `fingerprint_engine` on `release`, and allows the
 * `binary_version_registered` trigger type on `release_job`.
 */
export const binaryVersionRegistrationMigration: SqlMigration = {
  name: "0025_binary_version_registration",
  sql: `
    ALTER TABLE binary_version_fingerprint
      ADD COLUMN source TEXT NOT NULL DEFAULT 'inferred'
        CHECK (source IN ('registered', 'inferred')),
      ADD COLUMN engine TEXT,
      ADD COLUMN expansion_floor TIMESTAMPTZ,
      ADD COLUMN registered_by TEXT REFERENCES user_account (id) ON DELETE SET NULL,
      ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      ADD COLUMN fingerprint_source TEXT
        CHECK (fingerprint_source IN ('artifact', 'project', 'flag')),
      ADD COLUMN version_source TEXT
        CHECK (version_source IN ('artifact', 'project', 'flag')),
      ADD COLUMN artifact_sha256 TEXT,
      ADD COLUMN build_number TEXT,
      ADD COLUMN build_time TIMESTAMPTZ,
      ADD COLUMN checkout_commit TEXT,
      ADD COLUMN checkout_dirty BOOLEAN;

    UPDATE binary_version_fingerprint
    SET updated_at = created_at;

    ALTER TABLE release
      ADD COLUMN fingerprint_engine TEXT;

    ALTER TABLE release_job
      DROP CONSTRAINT release_job_trigger_type_check;
    ALTER TABLE release_job
      ADD CONSTRAINT release_job_trigger_type_check
      CHECK (trigger_type IN (
        'release_created', 'release_promoted', 'release_rolled_back',
        'release_patched', 'release_disabled', 'release_enabled',
        'binary_version_registered'
      ))
      NOT VALID;
  `,
};
