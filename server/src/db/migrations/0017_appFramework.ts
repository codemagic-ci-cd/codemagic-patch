import type { SqlMigration } from "./index";

/**
 * Existing apps are React Native. Leave framework names open so newer CLIs can register apps
 * on older servers.
 */
export const appFrameworkMigration: SqlMigration = {
  name: "0017_app_framework",
  sql: `
    ALTER TABLE app
      ADD COLUMN framework TEXT NOT NULL DEFAULT 'react-native';
  `,
};
