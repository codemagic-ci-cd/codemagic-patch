export interface ReleasePreviewProblemDetails {
  detail?: string;
  errors?: Array<{
    field?: string;
    message?: string;
    reason?: string;
  }>;
  status?: number;
  title?: string;
  type?: string;
  [key: string]: unknown;
}

export type ReleasePreviewCheck =
  | {
      binary_version?: string;
      code: "fingerprint";
      reason?:
        | "engine_mismatch"
        | "fingerprint_disagreement"
        | "no_fingerprint"
        | "unknown_fingerprint"
        | "unregistered";
      status: "blocked" | "not_checked" | "ok" | "warning";
      stored_engine?: string | null;
      stored_fingerprint?: string | null;
      stored_fingerprint_source?: "artifact" | "flag" | "project" | null;
      stored_source?: "inferred" | "registered";
    }
  | {
      app_platform?: "android" | "ios";
      code: "platform";
      reason?: "platform_mismatch";
      request_platform?: "android" | "ios";
      status: "blocked" | "ok";
    }
  | {
      code: "release_gate";
      reason?: "promotion_required";
      status: "blocked" | "ok";
    }
  | {
      code: "active_rollout";
      reason?: "active_rollout_exists";
      release_id?: string;
      release_label?: string;
      rollout_percentage?: number;
      status: "blocked" | "ok";
    }
  | {
      code: "signature";
      reason?: "signature_required";
      status: "blocked" | "ok";
    }
  | {
      active_job?: {
        job_id: string;
        release_id: string;
        status: "queued" | "running";
      };
      code: "active_job";
      reason?: "active_release_job_exists";
      status: "ok" | "warning";
    }
  | {
      code: "duplicate_release";
      latest_release_id?: string;
      latest_release_label?: string;
      reason?: "duplicate_release" | "no_bundle";
      status: "blocked" | "not_checked" | "ok" | "warning";
    };

export interface ReleasePreviewNativeCompatibility {
  compared_count: number;
  latest_contiguous_matches: string[];
  matching_binary_versions: string[];
  reason:
    | "engine_mismatch"
    | "fingerprint_disagreement"
    | "matched"
    | "no_binary_versions"
    | "no_registered_binary_versions"
    | "target_unregistered"
    | "unknown_fingerprint";
  scope: "latest" | "target";
  status: "no" | "unsure" | "yes";
}

export interface ReleasePreviewTarget {
  binary_version: string;
  embedded_bundle: boolean;
  matches: boolean | null;
  resolution_source: "explicit" | "fingerprint";
}

export interface ReleasePreviewBinaryVersion {
  binary_version: string;
  embedded_bundle: boolean;
  engine_matches: boolean | null;
  fingerprint_source: "artifact" | "flag" | "project" | null;
  matches: boolean | null;
  source: "inferred" | "registered";
  version_source: "artifact" | "flag" | "project" | null;
}

export interface ReleasePreviewDeployment {
  /** Absent on servers that predate phased rollout previews. */
  phased_rollout?: {
    enabled: boolean;
    steps: number[];
    soak_minutes: number;
    min_reports: number;
    max_crash_rollback_rate: number;
  };
  app_id: string;
  app_name: string;
  id: string;
  name: string;
  platform: "android" | "ios" | null;
}

export interface ReleasePreviewResponse {
  binary_versions: ReleasePreviewBinaryVersion[];
  can_deploy: boolean;
  checks: ReleasePreviewCheck[];
  deploy_blocker_reason: "permission_denied" | "service_account_required" | null;
  deployment: ReleasePreviewDeployment;
  eligible: boolean;
  hint: string | null;
  matching_binary_versions: string[];
  native_compatibility: ReleasePreviewNativeCompatibility | null;
  problem?: ReleasePreviewProblemDetails | null;
  recommended_target_binary_version: string | null;
  summary_reason:
    | "active_rollout"
    | "duplicate_release"
    | "engine_mismatch"
    | "fingerprint_disagreement"
    | "ok"
    | "platform_mismatch"
    | "promotion_required"
    | "signature_required"
    | "unregistered";
  target_status:
    | "engine_mismatch"
    | "fingerprint_disagreement"
    | "inferred"
    | "matched"
    | "registered"
    | "unknown_fingerprint"
    | "unregistered"
    | null;
  targets: ReleasePreviewTarget[];
}

export interface ServerCheckSkipped {
  reason: "no_credentials" | "unsupported_server";
  status: "skipped";
}

export type ServerCheckResult = ReleasePreviewResponse | ServerCheckSkipped;

const PROBLEM_TYPE_PREFIX = "https://codemagic.io/patch/errors/";

export function isServerCheckPreview(
  serverCheck: ServerCheckResult | undefined,
): serverCheck is ReleasePreviewResponse {
  return serverCheck !== undefined && "eligible" in serverCheck;
}

export type PreviewRollout =
  | { rolloutPercentage: number; rolloutSource: "explicit" | "deployment" | "artifact" }
  | { rolloutPercentage?: undefined; rolloutSource: "unknown" };

/** Only for display. An implicit step must still be resolved under the server's upload lock. */
export function previewRollout(
  serverCheck: ServerCheckResult | undefined,
  explicit?: number,
  artifactDefault?: number,
): PreviewRollout {
  if (explicit !== undefined) {
    return { rolloutPercentage: explicit, rolloutSource: "explicit" };
  }
  const policy = isServerCheckPreview(serverCheck)
    ? serverCheck.deployment.phased_rollout
    : undefined;
  if (policy?.enabled === false) {
    return artifactDefault === undefined
      ? { rolloutPercentage: 100, rolloutSource: "deployment" }
      : { rolloutPercentage: artifactDefault, rolloutSource: "artifact" };
  }
  const first = policy?.steps?.[0];
  if (
    policy?.enabled === true &&
    first !== undefined &&
    Number.isInteger(first) &&
    first >= 1 &&
    first <= 100
  ) {
    return { rolloutPercentage: first, rolloutSource: "deployment" };
  }
  return { rolloutSource: "unknown" };
}

export function formatPreviewRollout(settings: {
  rolloutPercentage?: number;
  rolloutSource?: string;
}): string {
  const { rolloutPercentage, rolloutSource } = settings;
  if (rolloutPercentage === undefined) return "deployment default (unknown)";
  const suffix =
    rolloutSource === "deployment"
      ? " (deployment default)"
      : rolloutSource === "artifact"
        ? " (artifact default)"
        : "";
  return String(rolloutPercentage) + "%" + suffix;
}

export function findReleasePreviewCheck<
  TCode extends ReleasePreviewCheck["code"],
>(
  preview: ReleasePreviewResponse,
  code: TCode,
): Extract<ReleasePreviewCheck, { code: TCode }> | undefined {
  return preview.checks.find(
    (check): check is Extract<ReleasePreviewCheck, { code: TCode }> =>
      check.code === code,
  );
}

export function hasNonFingerprintDeployBlocker(
  preview: ReleasePreviewResponse,
): boolean {
  if (!preview.can_deploy) {
    return true;
  }
  return preview.checks.some(
    (check) => check.code !== "fingerprint" && check.status === "blocked",
  );
}

export function isPreviewBlockedForDeploy(
  preview: ReleasePreviewResponse,
): boolean {
  return !preview.eligible || !preview.can_deploy;
}

/**
 * Returns the warning text for an active release job without any leading
 * `"Warning: "` prefix so callers (`progress.warn`, stderr helpers) apply
 * their own single prefix consistently.
 */
export function formatActiveJobWarning(
  preview: ReleasePreviewResponse,
): string | null {
  const activeJobCheck = preview.checks.find(
    (check) => check.code === "active_job" && check.status === "warning",
  );
  if (!activeJobCheck || activeJobCheck.code !== "active_job") {
    return null;
  }
  const jobInfo = activeJobCheck.active_job
    ? ` (${activeJobCheck.active_job.job_id}, ${activeJobCheck.active_job.status})`
    : "";
  return `deployment "${preview.deployment.name}" already has an active release job${jobInfo}. Uploading now may return 409 Conflict until it finishes.`;
}

/**
 * Returns the server-supplied RFC 9457 ProblemDetails for a blocked preview,
 * falling back to a single generic problem only if an unexpected response
 * omitted `problem`.
 */
export function resolveReleasePreviewProblem(
  preview: ReleasePreviewResponse,
): { problem: ReleasePreviewProblemDetails; status: number } {
  if (preview.problem) {
    return {
      problem: preview.problem,
      status:
        typeof preview.problem.status === "number"
          ? preview.problem.status
          : 409,
    };
  }

  const status = !preview.can_deploy ? 403 : 409;
  return {
    problem: {
      detail: preview.hint ?? "Release preview reported a blocking condition.",
      status,
      title: status === 403 ? "Forbidden" : "Conflict",
      type: `${PROBLEM_TYPE_PREFIX}${status === 403 ? "forbidden" : "release-conflict"}`,
    },
    status,
  };
}
