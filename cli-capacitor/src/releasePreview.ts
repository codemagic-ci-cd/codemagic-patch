import {
  findReleasePreviewCheck,
  formatActiveJobWarning,
  isPreviewBlockedForDeploy,
  isServerCheckPreview,
  resolveReleasePreviewProblem,
  type ReleasePreviewBinaryVersion,
  type ReleasePreviewCheck,
  type ReleasePreviewResponse,
  type ReleasePreviewTarget,
  type ServerCheckResult,
  type ServerCheckSkipped,
} from "@codemagic/patch-shared";

import {
  authenticatedRequest,
  type ApiTarget,
} from "./authenticatedRequest";
import { CLI_NAME } from "./branding";
import type { CliDeps } from "./deps";
import { HttpStatusError, RequestNetworkError } from "./http";
import { isRecord } from "./output";
import {
  getProblemTypeSuffix,
  HttpProblemError,
  ServerFeatureUnavailableError,
  type ProblemDetails,
} from "./problem-details";

export {
  findReleasePreviewCheck,
  formatActiveJobWarning,
  isPreviewBlockedForDeploy,
  isServerCheckPreview,
  type ReleasePreviewBinaryVersion,
  type ReleasePreviewCheck,
  type ReleasePreviewResponse,
  type ReleasePreviewTarget,
  type ServerCheckResult,
  type ServerCheckSkipped,
};

export const RELEASE_PREVIEW_UNSUPPORTED_MESSAGE = `This server does not support release preview (server too old). Upgrade the server to use \`${CLI_NAME} release check\`.`;

export interface ReleasePreviewRequestInput {
  degradeOnTransientError?: boolean;
  deploymentId: string;
  noDuplicateReleaseError?: boolean;
  packageHash?: string | null;
  signed: boolean;
  targetBinaryVersion: string;
}

export async function requestReleasePreviewRequired(
  deps: CliDeps,
  target: ApiTarget,
  input: ReleasePreviewRequestInput,
): Promise<ReleasePreviewResponse> {
  try {
    const response = await sendReleasePreviewRequest(deps, target, input);
    return parseReleasePreviewResponse(response);
  } catch (error) {
    if (error instanceof HttpStatusError && error.isMissingRoute()) {
      throw new ServerFeatureUnavailableError(
        new HttpProblemError(
          {
            detail: RELEASE_PREVIEW_UNSUPPORTED_MESSAGE,
            reason: "route_not_found",
            status: 404,
            title: "Not supported by this server",
          },
          404,
          target.serverUrl,
        ),
        RELEASE_PREVIEW_UNSUPPORTED_MESSAGE,
      );
    }
    throw error;
  }
}

export async function requestReleasePreviewOptional(
  deps: CliDeps,
  target: ApiTarget,
  input: ReleasePreviewRequestInput,
): Promise<
  | { kind: "degraded"; message: string }
  | { kind: "ok"; preview: ReleasePreviewResponse }
  | { kind: "unsupported" }
> {
  try {
    const response = await sendReleasePreviewRequest(deps, target, input);
    return { kind: "ok", preview: parseReleasePreviewResponse(response) };
  } catch (error) {
    if (isUnsupportedPreviewError(error)) {
      return { kind: "unsupported" };
    }
    if (
      input.degradeOnTransientError === true &&
      isTransientPreviewError(error)
    ) {
      return {
        kind: "degraded",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    throw error;
  }
}

function isUnsupportedPreviewError(error: unknown): boolean {
  return (
    (error instanceof HttpStatusError &&
      (error.isMissingRoute() || error.responseStatus === 501)) ||
    (error instanceof HttpProblemError && error.responseStatus === 501)
  );
}

function isTransientPreviewError(error: unknown): boolean {
  if (error instanceof RequestNetworkError) {
    return true;
  }
  if (error instanceof HttpProblemError || error instanceof HttpStatusError) {
    return error.responseStatus >= 500;
  }
  return false;
}

async function sendReleasePreviewRequest(
  deps: CliDeps,
  target: ApiTarget,
  input: ReleasePreviewRequestInput,
): Promise<unknown> {
  const body: Record<string, unknown> = {
    block_on_fingerprint_mismatch: false,
    fingerprint: null,
    fingerprint_engine: null,
    signed: input.signed,
    target_binary_version: input.targetBinaryVersion,
    ...(input.noDuplicateReleaseError === true
      ? { no_duplicate_release_error: true }
      : {}),
    ...(input.packageHash !== undefined && input.packageHash !== null
      ? { package_hash: input.packageHash }
      : {}),
  };

  return authenticatedRequest(
    deps,
    target,
    `/v1/deployments/${encodeURIComponent(input.deploymentId)}/release-preview`,
    {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
  );
}

function parseReleasePreviewResponse(value: unknown): ReleasePreviewResponse {
  if (
    !isRecord(value) ||
    typeof value.eligible !== "boolean" ||
    typeof value.can_deploy !== "boolean" ||
    !Array.isArray(value.checks) ||
    !isRecord(value.deployment)
  ) {
    throw new Error("Server returned an unexpected release-preview payload.");
  }
  return value as unknown as ReleasePreviewResponse;
}

export function buildHttpProblemFromReleasePreview(
  preview: ReleasePreviewResponse,
  serverUrl: string,
): HttpProblemError {
  const { problem, status } = resolveReleasePreviewProblem(preview);
  const baseError = new HttpProblemError(
    problem as ProblemDetails,
    status,
    serverUrl,
  );

  if (getProblemTypeSuffix(baseError.problem.type) === "duplicate-release") {
    return new HttpProblemError(
      {
        ...baseError.problem,
        hint: "Re-run with --no-duplicate-release-error after verifying that accepting the duplicate is intended.",
      },
      baseError.responseStatus,
      baseError.serverUrl,
    );
  }

  return baseError;
}

export function renderReleaseCheckReport(
  preview: ReleasePreviewResponse,
  targetBinaryVersion: string,
): string {
  const lines: string[] = [];
  const appLabel = preview.deployment.platform
    ? `${preview.deployment.app_name} (${preview.deployment.platform})`
    : preview.deployment.app_name;

  lines.push(`App:        ${appLabel}`);
  lines.push(`Deployment: ${preview.deployment.name} (${preview.deployment.id})`);
  lines.push(
    `Verdict:    ${preview.eligible ? "eligible" : "blocked"} (${preview.summary_reason})`,
  );
  lines.push(
    `Permission: ${
      preview.can_deploy
        ? "allowed"
        : `denied (${preview.deploy_blocker_reason ?? "blocked"})`
    }`,
  );
  lines.push(
    `Target:     ${targetBinaryVersion}${
      preview.target_status ? ` (${preview.target_status})` : ""
    }`,
  );

  const targetRow = preview.binary_versions.find(
    (entry) => entry.binary_version === targetBinaryVersion,
  );
  lines.push(
    `Embedded bundle: ${targetRow?.embedded_bundle === true ? "registered" : "not registered"}`,
  );

  lines.push("");
  lines.push("Checks:");
  for (const check of preview.checks) {
    const detail = formatCheckDetail(check);
    lines.push(
      `  ${check.code.padEnd(18)} ${check.status.padEnd(12)} ${detail}`,
    );
  }

  if (preview.hint) {
    lines.push("");
    lines.push(`Hint: ${preview.hint}`);
  } else if (preview.eligible) {
    lines.push("");
    lines.push(
      `Next: run \`${CLI_NAME} release create --dry-run\` to archive, sign, and rehearse the full release.`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function formatCheckDetail(check: ReleasePreviewCheck): string {
  switch (check.code) {
    case "duplicate_release":
      if (check.reason === "no_bundle") {
        return "no bundle";
      }
      if (check.latest_release_label) {
        return `${check.reason ?? "duplicate_release"} (latest: ${check.latest_release_label})`;
      }
      return check.reason ?? "-";
    case "fingerprint":
      return check.reason === "no_fingerprint"
        ? "not used for Capacitor"
        : (check.reason ?? "-");
    case "platform":
      if (check.app_platform && check.request_platform) {
        return `app=${check.app_platform}, request=${check.request_platform}`;
      }
      return check.reason ?? "-";
    case "active_rollout":
      if (check.release_label && check.rollout_percentage !== undefined) {
        return `${check.release_label} at ${check.rollout_percentage}%`;
      }
      return check.reason ?? "-";
    case "active_job":
      if (check.active_job) {
        return `${check.active_job.job_id} (${check.active_job.status})`;
      }
      return check.reason ?? "-";
    case "release_gate":
    case "signature":
      return check.reason ?? "-";
  }
}
