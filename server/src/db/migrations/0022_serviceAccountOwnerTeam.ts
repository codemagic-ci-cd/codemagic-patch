import type { SqlMigration } from "./index";

/**
 * Missing identity alone cannot prove service ownership. Backfill only audited,
 * still-unlinked accounts whose bindings stay within the owning team. Scan the audit log
 * before locking user_account.
 */
export const serviceAccountOwnerTeamMigration: SqlMigration = {
  name: "0022_service_account_owner_team",
  sql: `
    CREATE TEMPORARY TABLE provisioned_account ON COMMIT DROP AS
      SELECT DISTINCT ON (resource_id) resource_id, team_id
      FROM audit_event
      WHERE action = 'iam.user.provisioned'
        AND result = 'success'
      ORDER BY resource_id, timestamp;

    ALTER TABLE user_account
      ADD COLUMN owner_team_id TEXT REFERENCES team (id);
    ALTER TABLE user_account
      ADD CONSTRAINT chk_user_account_owner_team_no_identity
      CHECK (owner_team_id IS NULL OR oauth_provider IS NULL);
    CREATE INDEX idx_user_account_owner_team ON user_account (owner_team_id)
      WHERE owner_team_id IS NOT NULL;

    UPDATE user_account u
    SET owner_team_id = provisioned.team_id
    FROM provisioned_account provisioned
    WHERE u.id = provisioned.resource_id
      AND u.oauth_provider IS NULL
      AND EXISTS (
        SELECT 1
        FROM role_binding rb
        WHERE rb.principal_type = 'user'
          AND rb.principal_id = u.id
          AND rb.scope_type = 'team'
          AND rb.scope_id = provisioned.team_id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM role_binding rb
        WHERE rb.principal_type = 'user'
          AND rb.principal_id = u.id
          AND NOT (rb.scope_type = 'team' AND rb.scope_id = provisioned.team_id)
      );
  `,
};
