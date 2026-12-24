import type { SqlMigration } from "./index";

/** Slack's app ID must identify one team before the server can look up its signing secret. */
export const slackConnectionMigration: SqlMigration = {
  name: "0027_slack_connection",
  sql: `
    CREATE TABLE slack_connection (
      id              TEXT PRIMARY KEY,
      team_id         TEXT NOT NULL UNIQUE REFERENCES team (id) ON DELETE CASCADE,
      slack_app_id    TEXT NOT NULL UNIQUE,
      signing_secret  TEXT NOT NULL,
      slack_team_id   TEXT,
      created_by      TEXT REFERENCES user_account (id) ON DELETE SET NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    INSERT INTO role_permission (role_definition_id, action)
    VALUES
      ('role_admin', 'slack.manage'),
      ('role_owner', 'slack.manage')
    ON CONFLICT (role_definition_id, action) DO NOTHING;
  `,
};
