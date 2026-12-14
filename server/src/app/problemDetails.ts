import type { FastifyReply } from "fastify";

export interface ProblemDetails {
  detail: string;
  errors?: ProblemFieldError[];
  instance?: string;
  status: number;
  title: string;
  type: string;
  [key: string]: unknown;
}

export interface ProblemFieldError {
  field: string;
  message: string;
  reason: string;
}

export type ProblemTypeSuffix =
  | "account-disabled"
  | "active-release-job"
  | "authentication-required"
  | "app-conflict"
  | "binary-version-conflict"
  | "duplicate-release"
  | "fingerprint-disagreement"
  | "forbidden"
  | "github-handle-lookup-failed"
  | "github-handle-not-found"
  | "idempotency-in-progress"
  | "idempotency-mismatch"
  | "deployment-conflict"
  | "deployment-protected"
  | "invitation-conflict"
  | "invitation-not-pending"
  | "invalid-status-transition"
  | "not-found"
  | "platform-mismatch"
  | "promotion-required"
  | "release-conflict"
  | "role-binding-exists"
  | "service-account-required"
  | "role-not-supported"
  | "service-account-conflict"
  | "slack-app-in-use"
  | "slack-not-connected"
  | "rollback-target-changed"
  | "rollback-no-op"
  | "status-transition-conflict"
  | "team-conflict"
  | "last-owner"
  | "user-exists"
  | "validation-error"
  | "webhook-delivery-pending"
  | "webhook-disabled"
  | "webhook-limit-reached";

const PROBLEM_TYPE_BASE = "https://codemagic.io/patch/errors";

export function createProblem(input: {
  detail: string;
  extensions?: Record<string, unknown>;
  status: number;
  typeSuffix?: ProblemTypeSuffix;
}): ProblemDetails {
  return {
    detail: input.detail,
    status: input.status,
    title: problemTitleForType(input.typeSuffix, input.status),
    type: input.typeSuffix
      ? `${PROBLEM_TYPE_BASE}/${input.typeSuffix}`
      : "about:blank",
    ...input.extensions,
  };
}

export function createValidationProblem(
  detail: string,
  errors?: ProblemFieldError[],
  extensions?: Record<string, unknown>,
): ProblemDetails {
  return createProblem({
    detail,
    // The caller's first: an extension adds to a validation problem, and must not be
    // able to replace its field errors.
    extensions: {
      ...extensions,
      ...(errors && errors.length > 0 ? { errors } : {}),
    },
    status: 400,
    typeSuffix: "validation-error",
  });
}

export function sendProblem(
  reply: FastifyReply,
  problem: ProblemDetails,
): ProblemDetails {
  reply.status(problem.status);
  reply.type("application/problem+json");

  return problem;
}

function problemTitleForType(
  typeSuffix: ProblemTypeSuffix | undefined,
  status: number,
): string {
  if (typeSuffix === "account-disabled") {
    return "Account disabled";
  }

  if (typeSuffix === "active-release-job") {
    return "Active release job already exists";
  }

  if (typeSuffix === "authentication-required") {
    return "Authentication required";
  }

  if (typeSuffix === "app-conflict") {
    return "App already exists";
  }

  if (typeSuffix === "binary-version-conflict") {
    return "Binary version conflict";
  }

  if (typeSuffix === "duplicate-release") {
    return "Duplicate release";
  }

  if (typeSuffix === "fingerprint-disagreement") {
    return "Fingerprint disagreement";
  }

  if (typeSuffix === "forbidden") {
    return "Forbidden";
  }

  if (typeSuffix === "github-handle-not-found") {
    return "GitHub handle not found";
  }

  if (typeSuffix === "github-handle-lookup-failed") {
    return "GitHub handle lookup failed";
  }

  if (typeSuffix === "idempotency-in-progress") {
    return "Idempotent request in progress";
  }

  if (typeSuffix === "idempotency-mismatch") {
    return "Idempotency key mismatch";
  }

  if (typeSuffix === "deployment-conflict") {
    return "Deployment already exists";
  }

  if (typeSuffix === "deployment-protected") {
    return "Deployment protected";
  }

  if (typeSuffix === "invitation-conflict") {
    return "Invitation conflict";
  }

  if (typeSuffix === "invitation-not-pending") {
    return "Invitation is not pending";
  }

  if (typeSuffix === "invalid-status-transition") {
    return "Invalid status transition";
  }

  if (typeSuffix === "not-found") {
    return "Resource not found";
  }

  if (typeSuffix === "platform-mismatch") {
    return "Platform mismatch";
  }

  if (typeSuffix === "promotion-required") {
    return "Promotion required";
  }

  if (typeSuffix === "release-conflict") {
    return "Active rollout blocks new release";
  }

  if (typeSuffix === "service-account-required") {
    return "Service account required";
  }

  if (typeSuffix === "role-binding-exists") {
    return "Role binding already exists";
  }

  if (typeSuffix === "role-not-supported") {
    return "Role not supported";
  }

  if (typeSuffix === "rollback-target-changed") return "Rollback target changed";

  if (typeSuffix === "rollback-no-op") {
    return "Rollback target is already live";
  }

  if (typeSuffix === "status-transition-conflict") {
    return "Status transition conflict";
  }

  if (typeSuffix === "team-conflict") {
    return "Team already exists";
  }

  if (typeSuffix === "last-owner") {
    return "Last owner";
  }

  if (typeSuffix === "service-account-conflict") {
    return "Service account conflict";
  }

  if (typeSuffix === "slack-app-in-use") {
    return "Slack app in use";
  }

  if (typeSuffix === "slack-not-connected") {
    return "Slack not connected";
  }

  if (typeSuffix === "validation-error") {
    return "Validation error";
  }

  if (typeSuffix === "webhook-delivery-pending") {
    return "Webhook delivery is still pending";
  }

  if (typeSuffix === "webhook-disabled") {
    return "Webhook is disabled";
  }

  if (typeSuffix === "webhook-limit-reached") {
    return "Webhook limit reached";
  }

  return defaultProblemTitle(status);
}

function defaultProblemTitle(status: number): string {
  if (status === 401) {
    return "Unauthorized";
  }

  if (status === 403) {
    return "Forbidden";
  }

  if (status === 404) {
    return "Resource not found";
  }

  if (status === 409) {
    return "Conflict";
  }

  if (status === 413) {
    return "Payload Too Large";
  }

  if (status === 415) {
    return "Unsupported Media Type";
  }

  if (status === 501) {
    return "Not Implemented";
  }

  if (status === 503) {
    return "Service Unavailable";
  }

  return "Error";
}
