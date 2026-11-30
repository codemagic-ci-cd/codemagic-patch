import type { SqlMigration } from "./index";

// NULL identifies a system-created invitation. Keep ON DELETE RESTRICT so a
// deleted user cannot turn a user-created invitation into a system-created one.
export const systemCreatedInvitationsMigration: SqlMigration = {
  name: "0031_system_created_invitations",
  sql: `
    ALTER TABLE team_invitation
      ALTER COLUMN created_by DROP NOT NULL;
  `,
};
