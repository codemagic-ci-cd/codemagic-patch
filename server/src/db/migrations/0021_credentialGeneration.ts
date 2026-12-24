import type { SqlMigration } from "./index";

/**
 * Generation zero keeps existing credentials valid. Advancing the owner's generation also
 * invalidates credentials missed by row-level revocation.
 */
export const credentialGenerationMigration: SqlMigration = {
  name: "0021_credential_generation",
  sql: `
    ALTER TABLE user_account
      ADD COLUMN credential_generation INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE api_token
      ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE oauth_session
      ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
  `,
};
