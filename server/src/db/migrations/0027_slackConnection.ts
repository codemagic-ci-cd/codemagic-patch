import type { SqlMigration } from "./index";

/**
 * Per-team Slack app for the `/patch` slash command
 * (`server/specs/server-tech-spec.md` → Slack `/patch` command).
 *
 * `slack_app_id` is unique: the public route finds the team from the
 * request's `api_app_id` before it can verify the signature.
 *
 * `slack.manage` goes to the same two roles as `webhook.manage`.
 */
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
