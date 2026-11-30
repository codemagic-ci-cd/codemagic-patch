import type { AutoDisablePolicy, Release } from "../domain";

export const DEFAULT_AUTO_DISABLE_POLICY: AutoDisablePolicy = {
  disableThreshold: 0.5,
  enabled: false,
  minAgeMinutes: 0,
  minReports: 100,
  warningThreshold: null,
};

export interface AutoDisableCounts {
  applied: number;
  failed: number;
}

export interface AutoDisableDecision {
  /** Send `release.health_alert` once (warning threshold crossed and not yet alerted). */
  alert: boolean;
  applied: number;
  /** Disable the release (disable threshold crossed). */
  disable: boolean;
  failed: number;
  rate: number;
  reports: number;
}

export function noAutoDisableDecision(
  counts: AutoDisableCounts,
): AutoDisableDecision {
  const reports = counts.applied + counts.failed;
  return {
    alert: false,
    applied: counts.applied,
    disable: false,
    failed: counts.failed,
    rate: reports === 0 ? 0 : counts.failed / reports,
    reports,
  };
}

/**
 * Judge a release from its Applied and crash-rollback Failed reports in its
 * window. The minimum age runs from the publish time, which a successful
 * enable moves. Both `alert` and `disable` can be true in the same check when
 * a release crosses both thresholds at once.
 */
export function decideAutoDisable(input: {
  alertedAt: Date | null;
  counts: AutoDisableCounts;
  now: Date;
  policy: AutoDisablePolicy;
  publishedAt: Date;
}): AutoDisableDecision {
  const { counts, policy } = input;
  const none = noAutoDisableDecision(counts);
  if (!policy.enabled) {
    return none;
  }
  if (input.now.getTime() - input.publishedAt.getTime() < policy.minAgeMinutes * 60_000) {
    return none;
  }

  const { applied, failed } = counts;
  const reports = applied + failed;
  if (reports === 0 || reports < policy.minReports) {
    return none;
  }
  const rate = failed / reports;

  return {
    alert:
      policy.warningThreshold !== null &&
      input.alertedAt === null &&
      rate > policy.warningThreshold,
    applied,
    disable:
      policy.disableThreshold !== null && rate > policy.disableThreshold,
    failed,
    rate,
    reports,
  };
}

/** What the timer judged a release on. */
export interface AutoDisableJudgment {
  counts: AutoDisableCounts;
  publishedAt: Date;
}

/**
 * Re-runs a timer decision against the locked deployment's policy and the
 * locked release row. It no longer stands (`alert: false, disable: false`)
 * when the release is not the newest published one, or its publish time
 * (moved by every successful enable) differs from what the timer saw.
 */
export function recheckAutoDisableDecision(input: {
  isNewestPublished: boolean;
  judged: AutoDisableJudgment;
  now: Date;
  policy: AutoDisablePolicy;
  release: Pick<
    Release,
    "autoDisableAlertedAt" | "createdAt" | "processingFinishedAt" | "status"
  >;
}): AutoDisableDecision {
  const { judged, release } = input;
  const publishedAt = release.processingFinishedAt ?? release.createdAt;
  if (
    release.status !== "published" ||
    !input.isNewestPublished ||
    publishedAt.getTime() !== judged.publishedAt.getTime()
  ) {
    return noAutoDisableDecision(judged.counts);
  }
  return decideAutoDisable({
    alertedAt: release.autoDisableAlertedAt,
    counts: judged.counts,
    now: input.now,
    policy: input.policy,
    publishedAt,
  });
}

export interface AutoDisablePolicyJson {
  disable_threshold: number | null;
  enabled: boolean;
  min_age_minutes: number;
  min_reports: number;
  warning_threshold: number | null;
}

export function autoDisablePolicyToJson(
  policy: AutoDisablePolicy,
): AutoDisablePolicyJson {
  return {
    disable_threshold: policy.disableThreshold,
    enabled: policy.enabled,
    min_age_minutes: policy.minAgeMinutes,
    min_reports: policy.minReports,
    warning_threshold: policy.warningThreshold,
  };
}

function isThreshold(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1;
}

function isIntegerAtLeast(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min;
}

declare const storedAutoDisablePolicy: unique symbol;

/**
 * `deployment.auto_disable` as selected from the database, before parsing.
 * Branded so a domain `AutoDisablePolicy` cannot be passed for it.
 */
export type StoredAutoDisablePolicy = { readonly [storedAutoDisablePolicy]: true };

/**
 * Parses the stored JSONB, once, where the row is read. Missing or invalid
 * fields fall back to the defaults, and unknown keys are ignored.
 */
export function parseStoredAutoDisablePolicy(
  value: StoredAutoDisablePolicy | null | undefined,
): AutoDisablePolicy {
  const record =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const defaults = DEFAULT_AUTO_DISABLE_POLICY;

  const disableThreshold =
    record.disable_threshold === null
      ? null
      : isThreshold(record.disable_threshold)
        ? record.disable_threshold
        : defaults.disableThreshold;
  let warningThreshold =
    record.warning_threshold === null
      ? null
      : isThreshold(record.warning_threshold)
        ? record.warning_threshold
        : defaults.warningThreshold;
  if (
    warningThreshold !== null &&
    disableThreshold !== null &&
    warningThreshold >= disableThreshold
  ) {
    warningThreshold = null;
  }

  return {
    disableThreshold,
    enabled:
      typeof record.enabled === "boolean" ? record.enabled : defaults.enabled,
    minAgeMinutes: isIntegerAtLeast(record.min_age_minutes, 0)
      ? record.min_age_minutes
      : defaults.minAgeMinutes,
    minReports: isIntegerAtLeast(record.min_reports, 1)
      ? record.min_reports
      : defaults.minReports,
    warningThreshold,
  };
}

export type AutoDisablePolicyPatch = Partial<AutoDisablePolicy>;

export interface AutoDisablePolicyValidationError {
  field: string;
  kind: "error";
  message: string;
  reason: "invalid_type" | "invalid_value";
}

export type ParseAutoDisablePolicyPatchResult =
  | AutoDisablePolicyValidationError
  | { kind: "success"; value: AutoDisablePolicyPatch };

function fieldError(
  field: string,
  message: string,
  reason: "invalid_type" | "invalid_value" = "invalid_value",
): AutoDisablePolicyValidationError {
  return {
    field: `auto_disable.${field}`,
    kind: "error",
    message: `auto_disable.${field} ${message}`,
    reason,
  };
}

/** Cross-field validation on a complete policy (after merging a patch). */
export function validateAutoDisablePolicy(
  policy: AutoDisablePolicy,
): AutoDisablePolicyValidationError | null {
  if (
    policy.warningThreshold !== null &&
    policy.disableThreshold !== null &&
    policy.warningThreshold >= policy.disableThreshold
  ) {
    return fieldError(
      "warning_threshold",
      "must be less than auto_disable.disable_threshold",
    );
  }
  if (
    policy.enabled &&
    policy.warningThreshold === null &&
    policy.disableThreshold === null
  ) {
    return {
      field: "auto_disable",
      kind: "error",
      message:
        "auto_disable requires warning_threshold or disable_threshold when enabled",
      reason: "invalid_value",
    };
  }
  return null;
}

export function parseAutoDisablePolicyPatch(
  value: unknown,
): ParseAutoDisablePolicyPatchResult {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {
      field: "auto_disable",
      kind: "error",
      message: "auto_disable must be a JSON object",
      reason: "invalid_type",
    };
  }

  const body = value as Record<string, unknown>;
  const patch: AutoDisablePolicyPatch = {};

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") {
      return fieldError("enabled", "must be a boolean", "invalid_type");
    }
    patch.enabled = body.enabled;
  }

  if (body.warning_threshold !== undefined) {
    if (body.warning_threshold !== null && !isThreshold(body.warning_threshold)) {
      return fieldError("warning_threshold", "must be a number in (0, 1] or null");
    }
    patch.warningThreshold = body.warning_threshold;
  }

  if (body.disable_threshold !== undefined) {
    if (body.disable_threshold !== null && !isThreshold(body.disable_threshold)) {
      return fieldError("disable_threshold", "must be a number in (0, 1] or null");
    }
    patch.disableThreshold = body.disable_threshold;
  }

  if (body.min_reports !== undefined) {
    if (!isIntegerAtLeast(body.min_reports, 1)) {
      return fieldError("min_reports", "must be an integer >= 1");
    }
    patch.minReports = body.min_reports;
  }

  if (body.min_age_minutes !== undefined) {
    if (!isIntegerAtLeast(body.min_age_minutes, 0)) {
      return fieldError("min_age_minutes", "must be an integer >= 0");
    }
    patch.minAgeMinutes = body.min_age_minutes;
  }

  if (Object.keys(patch).length === 0) {
    return {
      field: "auto_disable",
      kind: "error",
      message:
        "auto_disable must include enabled, warning_threshold, disable_threshold, min_reports, or min_age_minutes",
      reason: "invalid_type",
    };
  }

  return { kind: "success", value: patch };
}

export function mergeAutoDisablePolicy(
  current: AutoDisablePolicy,
  patch: AutoDisablePolicyPatch,
): AutoDisablePolicy {
  return { ...current, ...patch };
}
