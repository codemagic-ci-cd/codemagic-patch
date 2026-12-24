import type { SqlMigration } from "./index";

/**
 * Generate the instance ID on first send so installations with reporting disabled never
 * receive one.
 */
export const serverInstanceMigration: SqlMigration = {
  name: "0020_server_instance",
  sql: `
    CREATE TABLE server_instance (
      singleton    BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
      instance_id  TEXT NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `,
};
