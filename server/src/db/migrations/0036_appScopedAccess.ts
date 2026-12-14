import type { SqlMigration } from "./index";

/**
 * App-scoped access (CMP-217). Role bindings already allow
 * `scope_type = 'app'`; this lets an invitation name the one app it grants
 * its role on (`app_id`, null for the whole team). A person can hold pending
 * invitations to several apps of a team, so the pending-uniqueness indexes
 * key on the app too.
 *
 * No foreign key, like `role_binding.scope_id`: moving or deleting an app
 * revokes its pending invitations (managementRepository), and the rows stay as
 * history naming the app they were for. A cascade would erase that history,
 * and SET NULL would turn an app invitation into a team-wide one.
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
