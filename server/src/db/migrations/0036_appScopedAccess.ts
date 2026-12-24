import type { SqlMigration } from "./index";

/**
 * Retain the app ID for invitation history. Setting it to null would expand the invitation
 * to the whole team.
 */
export const appScopedAccessMigration: SqlMigration = {
  name: "0036_app_scoped_access",
  sql: `
    ALTER TABLE team_invitation
      ADD COLUMN app_id TEXT;

    CREATE INDEX idx_team_invitation_app ON team_invitation (app_id)
      WHERE app_id IS NOT NULL;

    DROP INDEX idx_team_invitation_pending_email;
    CREATE UNIQUE INDEX idx_team_invitation_pending_email
      ON team_invitation (team_id, email, COALESCE(app_id, ''))
      WHERE status = 'pending' AND email IS NOT NULL;

    DROP INDEX idx_team_invitation_pending_oauth;
    CREATE UNIQUE INDEX idx_team_invitation_pending_oauth
      ON team_invitation (team_id, oauth_provider, oauth_subject, COALESCE(app_id, ''))
      WHERE status = 'pending' AND oauth_subject IS NOT NULL;
  `,
};
