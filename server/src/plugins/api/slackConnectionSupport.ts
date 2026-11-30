import { createProblem, type ProblemDetails } from "../../app/problemDetails";
import type { SlackConnection } from "../../domain";
import { SLACK_APP_ID_PATTERN } from "../../slack/appId";
import { isJsonObject, singleFieldValidationProblem } from "./routeValidation";

/** The form's `team_id`, which the public route compares it with, is always a `T…` id. */
const SLACK_TEAM_ID_PATTERN = /^T[A-Z0-9]{6,32}$/;
export const SLACK_SIGNING_SECRET_MAX_LENGTH = 256;

type Parsed<T> = { kind: "success"; value: T } | { kind: "error"; problem: ProblemDetails };

export interface SlackConnectionPutRequest {
  signingSecret: string;
  slackAppId: string;
  /** `undefined` when the body leaves the key out. */
  slackTeamId: string | null | undefined;
}

export function parseSlackConnectionPutInput(body: unknown): Parsed<SlackConnectionPutRequest> {
  if (!isJsonObject(body)) {
    return invalid("request body must be a JSON object", "slack_app_id", "required");
  }

  const slackAppId = requiredString(body.slack_app_id, "slack_app_id");
  if (slackAppId.kind === "error") {
    return slackAppId;
  }
  if (!SLACK_APP_ID_PATTERN.test(slackAppId.value)) {
    return invalid(
      "slack_app_id must be a Slack app id such as A0123456789",
      "slack_app_id",
      "invalid_format",
    );
  }

  const signingSecret = requiredString(body.signing_secret, "signing_secret");
  if (signingSecret.kind === "error") {
    return signingSecret;
  }
  if (signingSecret.value.length > SLACK_SIGNING_SECRET_MAX_LENGTH) {
    return invalid(
      `signing_secret must be at most ${SLACK_SIGNING_SECRET_MAX_LENGTH} characters`,
      "signing_secret",
      "out_of_range",
    );
  }

  const slackTeamId = body.slack_team_id;
  if (slackTeamId !== undefined && slackTeamId !== null) {
    if (typeof slackTeamId !== "string") {
      return invalid("slack_team_id must be a string or null", "slack_team_id", "invalid_type");
    }
    if (!SLACK_TEAM_ID_PATTERN.test(slackTeamId)) {
      return invalid(
        "slack_team_id must be a Slack workspace id such as T0123456789",
        "slack_team_id",
        "invalid_format",
      );
    }
  }

  return {
    kind: "success",
    value: { signingSecret: signingSecret.value, slackAppId: slackAppId.value, slackTeamId },
  };
}

function requiredString(value: unknown, field: string): Parsed<string> {
  if (value === undefined || value === null) {
    return invalid(`${field} is required`, field, "required");
  }
  if (typeof value !== "string") {
    return invalid(`${field} must be a string`, field, "invalid_type");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return invalid(`${field} is required`, field, "required");
  }

  return { kind: "success", value: trimmed };
}

function invalid(
  detail: string,
  field: string,
  reason: Parameters<typeof singleFieldValidationProblem>[2],
): { kind: "error"; problem: ProblemDetails } {
  return { kind: "error", problem: singleFieldValidationProblem(detail, field, reason) };
}

/** Says nothing about which team holds the app. */
export function createSlackAppInUseProblem(): ProblemDetails {
  return createProblem({
    detail: "this Slack app is already connected to another team; create a separate Slack app for this team",
    extensions: { outcome: "slack_app_in_use" },
    status: 409,
    typeSuffix: "slack-app-in-use",
  });
}

export function createSlackNotConnectedProblem(): ProblemDetails {
  return createProblem({
    detail: "this team has no Slack connection",
    extensions: { outcome: "not_found", reason: "slack_not_connected" },
    status: 404,
    typeSuffix: "slack-not-connected",
  });
}

/** What responses and audit snapshots show. Never the signing secret. */
export function toSlackConnectionWire(connection: SlackConnection) {
  return {
    created_at: connection.createdAt,
    id: connection.id,
    slack_app_id: connection.slackAppId,
    slack_team_id: connection.slackTeamId,
    team_id: connection.teamId,
    updated_at: connection.updatedAt,
  };
}
