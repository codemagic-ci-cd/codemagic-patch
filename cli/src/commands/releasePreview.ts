import {
  findReleasePreviewCheck,
  formatActiveJobWarning,
  hasNonFingerprintDeployBlocker,
  isPreviewBlockedForDeploy,
  isServerCheckPreview,
  resolveReleasePreviewProblem,
  type ReleasePreviewBinaryVersion,
  type ReleasePreviewCheck,
  type ReleasePreviewNativeCompatibility,
  type ReleasePreviewResponse,
  type ReleasePreviewTarget,
  type ServerCheckResult,
  type ServerCheckSkipped,
} from "@codemagic/patch-shared";

import { authenticatedRequest, hasCredentials } from "../authenticatedRequest";
import { HttpStatusError, RequestNetworkError } from "../http";
import { isRecord, renderTable, type Palette } from "../output";
import {
  getProblemTypeSuffix,
  HttpProblemError,
  type ProblemDetails,
} from "../problem-details";
import { enforceMutationSafety } from "./mutationSafety";
import type { InteractionContext } from "./releaseExecution";
import {
  checkReleaseCreateGatePreflight,
  type DeploymentGateSnapshot,
  type DryRunGateWarning,
} from "./releaseGatePreflight";
import {
  buildFingerprintDisagreementHint,
  formatFingerprintConflictLines,
  readFingerprintConflict,
  type FingerprintConflict,
} from "./releasePublication";
import {
  buildApiUrl,
  canPromptOnStderr,
  withRequiredServerRoute,
  type CommandDeps,
} from "./shared";

export {
  findReleasePreviewCheck,
  formatActiveJobWarning,
  hasNonFingerprintDeployBlocker,
  isPreviewBlockedForDeploy,
  isServerCheckPreview,
  type ReleasePreviewBinaryVersion,
  type ReleasePreviewCheck,
  type ReleasePreviewNativeCompatibility,
  type ReleasePreviewResponse,
  type ReleasePreviewTarget,
  type ServerCheckResult,
  type ServerCheckSkipped,
};

export const RELEASE_PREVIEW_UNSUPPORTED_MESSAGE =
  "This server does not support release preview (server too old). Upgrade the server to use `cmpatch release check`.";

export const RESULT_EXIT_CODE = Symbol("commandResultExitCode");
export const RELEASE_CHECK_META = Symbol("releaseCheckMeta");

export type ReleaseCheckMeta = {
  nativeOnly: boolean;
  targetBinaryVersion: string | null;
};

export function attachResultExitCode<T extends object>(
  result: T,
  exitCode: number,
): T {
  Object.defineProperty(result, RESULT_EXIT_CODE, {
    enumerable: false,
    value: exitCode,
  });
  return result;
}

export function readResultExitCode(result: unknown): number | null {
  if (
    isRecord(result) &&
    typeof (result as Record<symbol, unknown>)[RESULT_EXIT_CODE] === "number"
  ) {
    return (result as Record<symbol, number>)[RESULT_EXIT_CODE]!;
  }
  return null;
}

export function attachReleaseCheckMeta<T extends object>(
  result: T,
  meta: ReleaseCheckMeta,
): T {
  Object.defineProperty(result, RELEASE_CHECK_META, {
    enumerable: false,
    value: meta,
  });
  return result;
}

export function readReleaseCheckMeta(result: unknown): ReleaseCheckMeta | null {
  if (isRecord(result)) {
    const meta = (result as Record<symbol, unknown>)[RELEASE_CHECK_META];
    if (isRecord(meta) && typeof meta.nativeOnly === "boolean") {
      return meta as ReleaseCheckMeta;
    }
  }
  return null;
}

export type ReleasePreviewRequestInput = {
  blockOnFingerprintMismatch: boolean;
  degradeOnTransientError?: boolean;
  deploymentId: string;
  fingerprint: string | null;
  fingerprintEngine?: string | null;
  noDuplicateReleaseError?: boolean;
  packageHash?: string | null;
  platform?: "android" | "ios" | null;
  serverUrl: string;
  signed: boolean;
  targetBinaryVersion: string | null;
  token?: string;
};

export async function requestReleasePreviewRequired(
  deps: CommandDeps,
  input: ReleasePreviewRequestInput,
): Promise<ReleasePreviewResponse> {
  const response = await withRequiredServerRoute(
    sendReleasePreviewRequest(deps, input),
    RELEASE_PREVIEW_UNSUPPORTED_MESSAGE,
    input.serverUrl,
    true,
  );
  return parseReleasePreviewResponse(response);
}

export async function requestReleasePreviewOptional(
  deps: CommandDeps,
  input: ReleasePreviewRequestInput,
): Promise<
  | { kind: "degraded"; message: string }
  | { kind: "ok"; preview: ReleasePreviewResponse }
  | { kind: "unsupported" }
> {
  try {
    const response = await sendReleasePreviewRequest(deps, input);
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
  deps: CommandDeps,
  input: ReleasePreviewRequestInput,
): Promise<unknown> {
  const body: Record<string, unknown> = {
    block_on_fingerprint_mismatch: input.blockOnFingerprintMismatch,
    fingerprint: input.fingerprint,
    fingerprint_engine: input.fingerprintEngine ?? null,
    platform: input.platform ?? null,
    signed: input.signed,
    target_binary_version: input.targetBinaryVersion,
    ...(input.noDuplicateReleaseError === true
      ? { no_duplicate_release_error: true }
      : {}),
    ...(input.packageHash !== undefined && input.packageHash !== null
      ? { package_hash: input.packageHash }
      : {}),
  };

  return authenticatedRequest(deps, {
    init: {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
      },
      method: "POST",
    },
    serverUrl: input.serverUrl,
    token: input.token,
    url: buildApiUrl(
      input.serverUrl,
      `/v1/deployments/${encodeURIComponent(input.deploymentId)}/release-preview`,
    ),
  });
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

export function formatPreviewConfirmationFields(
  preview: ReleasePreviewResponse,
): Array<[string, string]> {
  const fields: Array<[string, string]> = [];
  const appLabel = preview.deployment.platform
    ? `${preview.deployment.app_name} (${preview.deployment.platform})`
    : preview.deployment.app_name;
  fields.push(["app", appLabel]);
  fields.push([
    "deployment",
    `${preview.deployment.name} (${preview.deployment.id})`,
  ]);
  if (preview.targets.length > 0) {
    const targetSummary = preview.targets
      .map((target) => {
        const parts: string[] = [target.resolution_source];
        if (target.embedded_bundle) {
          parts.push("embedded bundle");
        }
        return `${target.binary_version} (${parts.join(", ")})`;
      })
      .join(", ");
    fields.push(["targets", targetSummary]);
  }
  return fields;
}

function extractFingerprintConflictFromPreview(
  preview: ReleasePreviewResponse,
  input: {
    fingerprint: string | null;
    fingerprintEngine?: string | null;
    targetBinaryVersion: string;
  },
): FingerprintConflict | null {
  const fingerprintCheck = findReleasePreviewCheck(preview, "fingerprint");
  if (
    fingerprintCheck?.status !== "blocked" ||
    typeof fingerprintCheck.stored_fingerprint !== "string" ||
    typeof input.fingerprint !== "string"
  ) {
    return null;
  }

  return {
    binaryVersion: fingerprintCheck.binary_version ?? input.targetBinaryVersion,
    releaseEngine:
      typeof input.fingerprintEngine === "string" &&
      input.fingerprintEngine.length > 0
        ? input.fingerprintEngine
        : null,
    releaseFingerprint: input.fingerprint,
    storedEngine:
      typeof fingerprintCheck.stored_engine === "string" &&
      fingerprintCheck.stored_engine.length > 0
        ? fingerprintCheck.stored_engine
        : null,
    storedFingerprint: fingerprintCheck.stored_fingerprint,
    storedSource: fingerprintCheck.stored_source ?? null,
  };
}

/**
 * Converts a blocking release-preview response into the exact HttpProblemError
 * that POST /releases would return, using `preview.problem` from the server
 * verbatim when present so status codes, type URIs, and exit codes match.
 */
export function buildHttpProblemFromReleasePreview(
  preview: ReleasePreviewResponse,
  input: {
    fingerprint: string | null;
    fingerprintEngine?: string | null;
    serverUrl: string;
    targetBinaryVersion: string;
  },
): HttpProblemError {
  const { problem, status } = resolveReleasePreviewProblem(preview);
  const baseError = new HttpProblemError(
    problem as ProblemDetails,
    status,
    input.serverUrl,
  );

  if (getProblemTypeSuffix(baseError.problem.type) === "fingerprint-disagreement") {
    const conflict =
      readFingerprintConflict(baseError) ??
      extractFingerprintConflictFromPreview(preview, input);
    return new HttpProblemError(
      {
        ...baseError.problem,
        hint: buildFingerprintDisagreementHint(conflict),
      },
      baseError.responseStatus,
      baseError.serverUrl,
    );
  }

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

export async function runLiveReleasePreview(input: {
  allowFingerprintMismatch: boolean;
  baseConfirmFields: Array<[string, string | undefined]>;
  commandName: "release-react" | "release create";
  deploymentId: string;
  deps: CommandDeps;
  fingerprint: string;
  fingerprintEngine?: string | null;
  gateSnapshot: DeploymentGateSnapshot | null;
  interaction: InteractionContext;
  mutationSafety: "already-satisfied" | "required";
  noDuplicateReleaseError: boolean;
  onBeforePrompt?: () => void;
  onWarning?: (message: string) => void;
  packageHash?: string | null;
  platform?: "android" | "ios" | null;
  serverUrl: string;
  signed: boolean;
  skipGatePreflight?: boolean;
  targetBinaryVersion: string;
  token?: string;
}): Promise<{
  approvedFingerprintMismatch: boolean;
  interactiveFingerprintApproved: boolean;
}> {
  const previewAttempt = await requestReleasePreviewOptional(input.deps, {
    blockOnFingerprintMismatch: !input.allowFingerprintMismatch,
    degradeOnTransientError: true,
    deploymentId: input.deploymentId,
    fingerprint: input.fingerprint,
    fingerprintEngine: input.fingerprintEngine ?? null,
    noDuplicateReleaseError: input.noDuplicateReleaseError,
    ...(input.packageHash !== undefined ? { packageHash: input.packageHash } : {}),
    platform: input.platform ?? null,
    serverUrl: input.serverUrl,
    signed: input.signed,
    targetBinaryVersion: input.targetBinaryVersion,
    ...(input.token !== undefined ? { token: input.token } : {}),
  });

  if (previewAttempt.kind === "ok") {
    const { preview } = previewAttempt;
    const activeJobWarning = formatActiveJobWarning(preview);
    if (activeJobWarning !== null) {
      input.onWarning?.(activeJobWarning);
    }

    if (hasNonFingerprintDeployBlocker(preview)) {
      throw buildHttpProblemFromReleasePreview(preview, {
        fingerprint: input.fingerprint,
        fingerprintEngine: input.fingerprintEngine ?? null,
        serverUrl: input.serverUrl,
        targetBinaryVersion: input.targetBinaryVersion,
      });
    }

    const fingerprintCheck = findReleasePreviewCheck(preview, "fingerprint");
    const fingerprintBlocked = fingerprintCheck?.status === "blocked";
    const canConfirmInteractively =
      input.mutationSafety === "required" &&
      !input.interaction.explicitYes &&
      input.interaction.mode === "interactive" &&
      !input.interaction.machineOutput &&
      canPromptOnStderr(input.deps, false) &&
      input.deps.confirm !== undefined;

    if (fingerprintBlocked && !canConfirmInteractively) {
      throw buildHttpProblemFromReleasePreview(preview, {
        fingerprint: input.fingerprint,
        fingerprintEngine: input.fingerprintEngine ?? null,
        serverUrl: input.serverUrl,
        targetBinaryVersion: input.targetBinaryVersion,
      });
    }

    input.onBeforePrompt?.();
    if (input.mutationSafety === "required") {
      const conflict = fingerprintBlocked
        ? extractFingerprintConflictFromPreview(preview, {
            fingerprint: input.fingerprint,
            fingerprintEngine: input.fingerprintEngine ?? null,
            targetBinaryVersion: input.targetBinaryVersion,
          })
        : null;
      const confirmMessage = fingerprintBlocked
        ? conflict !== null
          ? [
              ...formatFingerprintConflictLines(conflict),
              `Publish ${input.commandName} anyway?`,
            ].join("\n")
          : `Native fingerprint differs from stored ${input.targetBinaryVersion}. Publish ${input.commandName} anyway?`
        : undefined;

      await enforceMutationSafety(input.deps, {
        commandName: input.commandName,
        ...(confirmMessage !== undefined ? { confirmMessage } : {}),
        dryRun: false,
        fields: [
          ...formatPreviewConfirmationFields(preview),
          ...input.baseConfirmFields.filter(
            ([key]) => key !== "deployment" && key !== "deploymentId",
          ),
        ],
        nonInteractive: input.interaction.mode !== "interactive",
        yes: input.interaction.explicitYes,
      });
    }

    return {
      approvedFingerprintMismatch:
        input.allowFingerprintMismatch || fingerprintBlocked,
      interactiveFingerprintApproved: fingerprintBlocked,
    };
  }

  if (input.skipGatePreflight !== true) {
    await checkReleaseCreateGatePreflight({
      deployment: input.gateSnapshot,
      deploymentId: input.deploymentId,
      deps: input.deps,
      dryRun: false,
      fetchDeploymentById: previewAttempt.kind === "unsupported",
      serverUrl: input.serverUrl,
      ...(input.token !== undefined ? { token: input.token } : {}),
    });
  }

  if (previewAttempt.kind === "degraded") {
    input.onWarning?.(
      `Pre-upload release preview failed (${previewAttempt.message}); continuing with upload.`,
    );
  }

  input.onBeforePrompt?.();
  if (input.mutationSafety === "required") {
    await enforceMutationSafety(input.deps, {
      commandName: input.commandName,
      dryRun: false,
      fields: input.baseConfirmFields,
      nonInteractive: input.interaction.mode !== "interactive",
      yes: input.interaction.explicitYes,
    });
  }

  return {
    approvedFingerprintMismatch: input.allowFingerprintMismatch,
    interactiveFingerprintApproved: false,
  };
}

export async function resolveDryRunServerCheck(input: {
  allowFingerprintMismatch: boolean;
  deploymentId: string;
  deploymentSelectorHasId: boolean;
  deps: CommandDeps;
  existingServerCheck?: ServerCheckResult;
  fingerprint: string | null;
  fingerprintEngine?: string | null;
  gateSnapshot: DeploymentGateSnapshot | null;
  noDuplicateReleaseError: boolean;
  onWarning?: (message: string) => void;
  packageHash?: string | null;
  platform?: "android" | "ios" | null;
  serverUrl: string;
  signed: boolean;
  skipGatePreflight?: boolean;
  suppressActiveJobWarning?: boolean;
  targetBinaryVersion: string;
  token?: string;
}): Promise<{
  serverCheck: ServerCheckResult;
  warnings: DryRunGateWarning[];
}> {
  if (input.existingServerCheck !== undefined) {
    return {
      serverCheck: input.existingServerCheck,
      warnings: [],
    };
  }

  if (
    input.deploymentSelectorHasId &&
    !(await hasCredentials(input.deps, {
      serverUrl: input.serverUrl,
      ...(input.token !== undefined ? { token: input.token } : {}),
    }))
  ) {
    return {
      serverCheck: {
        reason: "no_credentials",
        status: "skipped",
      },
      warnings: [],
    };
  }

  const previewAttempt = await requestReleasePreviewOptional(input.deps, {
    blockOnFingerprintMismatch: !input.allowFingerprintMismatch,
    deploymentId: input.deploymentId,
    fingerprint: input.fingerprint,
    fingerprintEngine: input.fingerprintEngine ?? null,
    noDuplicateReleaseError: input.noDuplicateReleaseError,
    ...(input.packageHash !== undefined ? { packageHash: input.packageHash } : {}),
    platform: input.platform ?? null,
    serverUrl: input.serverUrl,
    signed: input.signed,
    targetBinaryVersion: input.targetBinaryVersion,
    ...(input.token !== undefined ? { token: input.token } : {}),
  });

  if (previewAttempt.kind === "ok") {
    if (input.suppressActiveJobWarning !== true) {
      const activeJobWarning = formatActiveJobWarning(previewAttempt.preview);
      if (activeJobWarning !== null) {
        input.onWarning?.(activeJobWarning);
      }
    }
    return {
      serverCheck: previewAttempt.preview,
      warnings: [],
    };
  }

  let warnings: DryRunGateWarning[] = [];
  if (input.skipGatePreflight !== true) {
    const gatePreflight = await checkReleaseCreateGatePreflight({
      deployment: input.gateSnapshot,
      deploymentId: input.deploymentId,
      deps: input.deps,
      dryRun: true,
      fetchDeploymentById: true,
      ...(input.onWarning !== undefined
        ? { onDryRunWarning: input.onWarning }
        : {}),
      serverUrl: input.serverUrl,
      ...(input.token !== undefined ? { token: input.token } : {}),
    });
    warnings = gatePreflight.warnings;
  }

  return {
    serverCheck: {
      reason: "unsupported_server",
      status: "skipped",
    },
    warnings,
  };
}

export function renderReleaseCheckTable(
  result: unknown,
  palette: Palette,
): string | null {
  if (
    !isRecord(result) ||
    !isRecord(result.deployment) ||
    !Array.isArray(result.checks)
  ) {
    return null;
  }

  const preview = result as unknown as ReleasePreviewResponse;
  const meta = readReleaseCheckMeta(result);
  const nativeOnly = meta?.nativeOnly === true;
  const platformCheck = findReleasePreviewCheck(preview, "platform");
  const lines: string[] = [];

  const appLabel = preview.deployment.platform
    ? `${preview.deployment.app_name} (${preview.deployment.platform})`
    : preview.deployment.app_name;
  lines.push(`App:        ${appLabel}`);
  lines.push(`Deployment: ${preview.deployment.name} (${preview.deployment.id})`);

  if (nativeOnly) {
    const status = preview.native_compatibility?.status ?? "unsure";
    const reason = preview.native_compatibility?.reason ?? "unknown";
    const ok = status === "yes" && platformCheck?.status !== "blocked";
    const formattedStatus = ok
      ? palette.ok(status)
      : status === "unsure"
        ? palette.warn(status)
        : palette.err(status);
    lines.push(`Native compatibility: ${formattedStatus} (${reason})`);
  } else {
    const verdict = preview.eligible
      ? palette.ok(`eligible (${preview.summary_reason})`)
      : palette.err(`blocked (${preview.summary_reason})`);
    lines.push(`Verdict:    ${verdict}`);
    // `can_deploy` is only about the caller's credential, not the verdict.
    lines.push(
      `Permission: ${
        preview.can_deploy
          ? palette.ok("allowed")
          : palette.warn(`denied (${preview.deploy_blocker_reason ?? "blocked"})`)
      }`,
    );
  }

  if (meta?.targetBinaryVersion) {
    lines.push(
      `Target:     ${meta.targetBinaryVersion}${
        preview.target_status ? ` (${preview.target_status})` : ""
      }`,
    );
  } else if (preview.native_compatibility?.scope === "latest") {
    lines.push("Target:     latest registered binary versions");
  }

  if (
    preview.recommended_target_binary_version !== null &&
    preview.recommended_target_binary_version !== meta?.targetBinaryVersion
  ) {
    lines.push(
      `Recommended target: ${preview.recommended_target_binary_version}`,
    );
  }

  if (preview.native_compatibility !== null) {
    const nc = preview.native_compatibility;
    if (!nativeOnly) {
      lines.push(
        `Native compatibility: ${nc.status} (${nc.reason}, scope: ${nc.scope})`,
      );
    }
    if (nc.latest_contiguous_matches.length > 0) {
      lines.push(
        `Latest contiguous matches: ${nc.latest_contiguous_matches.join(", ")}`,
      );
    }
    if (nc.matching_binary_versions.length > 0) {
      lines.push(
        `Matching binary versions: ${nc.matching_binary_versions.join(", ")}`,
      );
    }
  }

  lines.push("");
  const checkRows = preview.checks.map((check) => [
    check.code,
    check.status,
    formatCheckDetail(check),
  ]);
  lines.push(
    renderTable(["CHECK", "STATUS", "DETAIL"], checkRows, (cell, column) =>
      column === 1
        ? formatCheckStatus(cell as ReleasePreviewCheck["status"], palette)
        : cell,
    ).trimEnd(),
  );

  if (preview.targets.length > 0) {
    lines.push("");
    const targetRows = preview.targets.map((target) => [
      target.binary_version,
      target.resolution_source,
      target.matches === null ? "-" : target.matches ? "yes" : "no",
      target.embedded_bundle ? "yes" : "no",
    ]);
    lines.push(
      renderTable(
        ["TARGET VERSION", "SOURCE", "MATCHES", "EMBEDDED BUNDLE"],
        targetRows,
      ).trimEnd(),
    );
  }

  if (preview.hint) {
    lines.push("");
    lines.push(`Hint: ${preview.hint}`);
  } else if (!nativeOnly && preview.eligible) {
    lines.push("");
    lines.push(
      "Next: run `cmpatch release-react --dry-run` (or `cmpatch release create --dry-run`) to build and rehearse the full release.",
    );
  }

  return `${lines.join("\n")}\n`;
}

function formatCheckStatus(
  status: ReleasePreviewCheck["status"],
  palette: Palette,
): string {
  switch (status) {
    case "ok":
      return palette.ok(status);
    case "blocked":
      return palette.err(status);
    case "warning":
      return palette.warn(status);
    case "not_checked":
      return palette.dim(status);
  }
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
    case "fingerprint": {
      const parts: string[] = [];
      if (check.reason) {
        parts.push(check.reason);
      }
      if (check.stored_source) {
        const prov = check.stored_fingerprint_source
          ? `${check.stored_source}/${check.stored_fingerprint_source}`
          : check.stored_source;
        parts.push(`stored: ${prov}`);
      }
      return parts.length > 0 ? parts.join(", ") : "-";
    }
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
