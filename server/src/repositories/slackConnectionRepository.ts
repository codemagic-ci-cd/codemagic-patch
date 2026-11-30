import type { Pool } from "pg";

import { withTransaction } from "../db";
import type { DatabasePool } from "../db";
import type { SlackConnection, SlackConnectionId, TeamId, UserId } from "../domain";
import { mapSlackConnectionRow, type SlackConnectionRow } from "./rowMappers";

const SLACK_APP_ID_CONSTRAINT = "slack_connection_slack_app_id_key";

const CONNECTION_COLUMNS = `
  id, team_id, slack_app_id, slack_team_id, created_by, created_at, updated_at
`;

export interface UpsertSlackConnectionInput {
  /** Recorded on insert only; an update keeps the original creator. */
  createdBy: UserId | null;
  /** Used on insert only; an update keeps the connection's id. */
  id: SlackConnectionId;
  now: Date;
  signingSecret: string;
  slackAppId: string;
  /** `undefined` keeps the stored value when the Slack app id is unchanged, and is null otherwise. */
  slackTeamId: string | null | undefined;
  teamId: TeamId;
}

export type UpsertSlackConnectionResult =
  | { outcome: "created"; connection: SlackConnection }
  | { outcome: "updated"; connection: SlackConnection; previous: SlackConnection }
  /** The Slack app id is connected to another team. */
  | { outcome: "slack_app_in_use" }
  | { outcome: "not_found"; reason: "team_not_found" };

/** What the public `/patch` route needs to verify a request and scope its digest. */
export interface SlackCommandConnection {
  connection: SlackConnection;
  signingSecret: string;
}

export interface SlackConnectionRepository {
  deleteConnection(teamId: TeamId): Promise<SlackConnection | null>;
  /** Only a connection whose team is active matches. */
  findActiveConnectionBySlackAppId(slackAppId: string): Promise<SlackCommandConnection | null>;
  getConnection(teamId: TeamId): Promise<SlackConnection | null>;
  upsertConnection(input: UpsertSlackConnectionInput): Promise<UpsertSlackConnectionResult>;
}

export function createPostgresSlackConnectionRepository(
  pool: DatabasePool | Pool,
): SlackConnectionRepository {
  return {
    async upsertConnection(input) {
      try {
        return await withTransaction(pool, async (client) => {
          // Serializes upserts within a team so insert-or-update is decided once.
          const team = await client.query(
            "SELECT id FROM team WHERE id = $1 FOR NO KEY UPDATE",
            [input.teamId],
          );
          if (team.rowCount === 0) {
            return { outcome: "not_found", reason: "team_not_found" } as const;
          }

          // Holds the row against a concurrent delete, so the UPDATE below finds it.
          const current = await client.query<SlackConnectionRow>(
            `SELECT ${CONNECTION_COLUMNS} FROM slack_connection WHERE team_id = $1 FOR UPDATE`,
            [input.teamId],
          );
          const previous = current.rows[0];

          if (previous) {
            const slackTeamId =
              input.slackTeamId !== undefined
                ? input.slackTeamId
                : previous.slack_app_id === input.slackAppId
                  ? previous.slack_team_id
                  : null;
            const updated = await client.query<SlackConnectionRow>(
              `
                UPDATE slack_connection
                SET slack_app_id = $2,
                    signing_secret = $3,
                    slack_team_id = $4,
                    updated_at = $5
                WHERE team_id = $1
                RETURNING ${CONNECTION_COLUMNS}
              `,
              [input.teamId, input.slackAppId, input.signingSecret, slackTeamId, input.now],
            );

            return {
              connection: mapSlackConnectionRow(requireRow(updated.rows[0])),
              outcome: "updated",
              previous: mapSlackConnectionRow(previous),
            } as const;
          }

          const inserted = await client.query<SlackConnectionRow>(
            `
              INSERT INTO slack_connection (
                id, team_id, slack_app_id, signing_secret, slack_team_id,
                created_by, created_at, updated_at
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
              RETURNING ${CONNECTION_COLUMNS}
            `,
            [
              input.id,
              input.teamId,
              input.slackAppId,
              input.signingSecret,
              input.slackTeamId ?? null,
              input.createdBy,
              input.now,
            ],
          );

          return {
            connection: mapSlackConnectionRow(requireRow(inserted.rows[0])),
            outcome: "created",
          } as const;
        });
      } catch (error) {
        if (isSlackAppIdConflict(error)) {
          return { outcome: "slack_app_in_use" };
        }
        throw error;
      }
    },

    async getConnection(teamId) {
      const result = await pool.query<SlackConnectionRow>(
        `SELECT ${CONNECTION_COLUMNS} FROM slack_connection WHERE team_id = $1`,
        [teamId],
      );
      const row = result.rows[0];

      return row ? mapSlackConnectionRow(row) : null;
    },

    async deleteConnection(teamId) {
      const result = await pool.query<SlackConnectionRow>(
        `DELETE FROM slack_connection WHERE team_id = $1 RETURNING ${CONNECTION_COLUMNS}`,
        [teamId],
      );
      const row = result.rows[0];

      return row ? mapSlackConnectionRow(row) : null;
    },

    async findActiveConnectionBySlackAppId(slackAppId) {
      const result = await pool.query<SlackConnectionRow & { signing_secret: string }>(
        `
          SELECT
            sc.id, sc.team_id, sc.slack_app_id, sc.slack_team_id, sc.created_by,
            sc.created_at, sc.updated_at, sc.signing_secret
          FROM slack_connection sc
          JOIN team t ON t.id = sc.team_id
          WHERE sc.slack_app_id = $1
            AND t.status = 'active'
        `,
        [slackAppId],
      );
      const row = result.rows[0];

      return row
        ? { connection: mapSlackConnectionRow(row), signingSecret: row.signing_secret }
        : null;
    },
  };
}

function isSlackAppIdConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    error.constraint === SLACK_APP_ID_CONSTRAINT
  );
}

function requireRow<T>(row: T | undefined): T {
  if (!row) {
    throw new Error("Expected slack_connection row to exist");
  }

  return row;
}
