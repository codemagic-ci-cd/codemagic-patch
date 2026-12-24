import type { SqlMigration } from "./index";

// Permit deleted actors to become null without losing invitation history.
export const teamInvitationStatusFieldsMigration: SqlMigration = {
  name: "0012_team_invitation_status_fields",
  sql: `
    ALTER TABLE team_invitation
      DROP CONSTRAINT chk_team_invitation_status_fields;

    ALTER TABLE team_invitation
      ADD CONSTRAINT chk_team_invitation_status_fields
        CHECK (
          (
            status = 'pending'
            AND accepted_by IS NULL
            AND accepted_at IS NULL
            AND role_binding_id IS NULL
            AND revoked_by IS NULL
            AND revoked_at IS NULL
          )
          OR (
            status = 'accepted'
            AND accepted_at IS NOT NULL
            AND revoked_by IS NULL
            AND revoked_at IS NULL
          )
          OR (
            status = 'revoked'
            AND accepted_by IS NULL
            AND accepted_at IS NULL
            AND role_binding_id IS NULL
            AND revoked_at IS NOT NULL
          )
          OR (
            status = 'expired'
            AND accepted_by IS NULL
            AND accepted_at IS NULL
            AND role_binding_id IS NULL
            AND revoked_by IS NULL
            AND revoked_at IS NULL
          )
        );
  `,
};
