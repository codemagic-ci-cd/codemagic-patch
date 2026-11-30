import type { SqlMigration } from "./index";

/**
 * The store platform an app ships to, `ios` or `android`, which release
 * creation, binary registration and promote check a request against. Null
 * means not recorded, and every app created before this column is null.
 */
export const appPlatformMigration: SqlMigration = {
  name: "0028_app_platform",
  sql: `
    ALTER TABLE app
      ADD COLUMN platform TEXT;
  `,
};
