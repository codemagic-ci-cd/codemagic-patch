import type { SqlMigration } from "./index";

/**
 * Lets a registration carry the bundle its binary was built with: a nullable
 * fingerprint, the embedded bundle columns on `binary_version_fingerprint`, and
 * `binary_version_embedded_hash`, the embedded hashes that have a manifest.
 */
export const embeddedBundleRegistrationMigration: SqlMigration = {
  name: "0026_embedded_bundle_registration",
  sql: `
    ALTER TABLE binary_version_fingerprint
      ALTER COLUMN fingerprint DROP NOT NULL,
      ADD COLUMN embedded_package_hash TEXT,
      ADD COLUMN embedded_bundle_size BIGINT,
      ADD COLUMN embedded_file_count INTEGER,
      ADD COLUMN embedded_bundle_id TEXT,
      ADD CONSTRAINT binary_version_fingerprint_embedded_bundle_check
        CHECK (num_nonnulls(
          embedded_package_hash,
          embedded_bundle_size,
          embedded_file_count,
          embedded_bundle_id
        ) IN (0, 4)),
      ADD CONSTRAINT binary_version_fingerprint_source_values_check
        CHECK (
          (source = 'inferred'
            AND fingerprint IS NOT NULL
            AND embedded_package_hash IS NULL)
          OR (source = 'registered'
            AND (fingerprint IS NOT NULL OR embedded_package_hash IS NOT NULL))
        );

    CREATE TABLE binary_version_embedded_hash (
      deployment_id   TEXT NOT NULL REFERENCES deployment (id) ON DELETE CASCADE,
      binary_version  TEXT NOT NULL,
      package_hash    TEXT NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (deployment_id, binary_version, package_hash)
    );
  `,
};
