import type { SqlMigration } from "./index";

/**
 * The platform a registration named, the store artifact's when it had one.
 * Null on an inferred row and on a registration that named none. A deployment's
 * registrations are refused when they name two platforms.
 */
export const binaryVersionPlatformMigration: SqlMigration = {
  name: "0030_binary_version_platform",
  sql: `
    ALTER TABLE binary_version_fingerprint
      ADD COLUMN platform TEXT,
      ADD CONSTRAINT binary_version_fingerprint_platform_check
        CHECK (platform IS NULL OR platform IN ('ios', 'android'));
  `,
};
