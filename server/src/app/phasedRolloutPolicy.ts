import type { PhasedRolloutPolicy } from "../domain/types";

export const DEFAULT_PHASED_ROLLOUT_POLICY: PhasedRolloutPolicy = {
  enabled: false,
  steps: [10, 25, 50, 100],
  soakMinutes: 360,
  minReports: 100,
  maxCrashRollbackRate: 0.1,
};

export function phasedRolloutPolicyToJson(
  policy = DEFAULT_PHASED_ROLLOUT_POLICY,
) {
  return {
    enabled: policy.enabled,
    steps: policy.steps,
    soak_minutes: policy.soakMinutes,
    min_reports: policy.minReports,
    max_crash_rollback_rate: policy.maxCrashRollbackRate,
  };
}

export type PhasedRolloutPatch = Partial<PhasedRolloutPolicy>;

export function parsePhasedRolloutPatch(
  value: unknown,
):
  | { kind: "success"; value: PhasedRolloutPatch }
  | { kind: "error"; field: string; message: string } {
  const error = (key: string, message: string) => {
    const field = key ? "phased_rollout." + key : "phased_rollout";
    return { kind: "error" as const, field, message: field + " " + message };
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return error("", "must be a JSON object");
  }
  const patch: PhasedRolloutPatch = {};
  for (const [key, item] of Object.entries(value)) {
    switch (key) {
      case "enabled":
        if (typeof item !== "boolean") return error(key, "must be a boolean");
        patch.enabled = item;
        break;
      case "steps":
        if (
          !Array.isArray(item) ||
          !item.length ||
          !item.every(
            (step, i) =>
              Number.isInteger(step) &&
              step >= 1 &&
              step <= 100 &&
              (!i || step > item[i - 1]),
          )
        ) {
          return error(
            key,
            "must contain strictly increasing integers from 1 to 100",
          );
        }
        patch.steps = item;
        break;
      case "min_reports":
        if (!Number.isSafeInteger(item) || item < 1)
          return error(key, "must be a positive integer");
        patch.minReports = item;
        break;
      case "soak_minutes":
        if (!Number.isInteger(item) || item < 0 || item > 2147483647)
          return error(key, "must be a nonnegative 32-bit integer");
        patch.soakMinutes = item;
        break;
      case "max_crash_rollback_rate":
        if (!Number.isFinite(item) || item < 0 || item > 1)
          return error(key, "must be between 0 and 1");
        patch.maxCrashRollbackRate = item;
        break;
    }
  }
  return Object.keys(patch).length
    ? { kind: "success", value: patch }
    : error("", "requires a policy field");
}

export function parseStoredPhasedRollout(value: unknown): PhasedRolloutPolicy {
  const parsed = parsePhasedRolloutPatch(value);
  return parsed.kind === "success"
    ? { ...DEFAULT_PHASED_ROLLOUT_POLICY, ...parsed.value }
    : DEFAULT_PHASED_ROLLOUT_POLICY;
}

export function startingPercentage(value: unknown): number {
  const policy = parseStoredPhasedRollout(value);
  return policy.enabled ? policy.steps[0]! : 100;
}

export interface RolloutContext {
  rolloutPercentage: number;
  createdAt: Date;
  processingFinishedAt: Date | null;
  phasedRolloutStepAt?: Date | null;
  phasedRolloutPausedAt?: Date | null;
  eligible: boolean;
  activeJob: boolean;
  advancing: boolean;
  lastJobFailed: boolean;
  autoDisableBlocked: boolean;
}

export interface PhasedRolloutDecision {
  state:
    | "waiting"
    | "advancing"
    | "blocked"
    | "paused"
    | "completed"
    | "not_eligible";
  blockers: string[];
  next_percentage: number | null;
  next_step_earliest_at: Date | null;
  paused_at: Date | null;
  health: { reports: number; rate: number } | null;
}

export interface PhasedRolloutCounts {
  applied: number;
  failed: number;
  /**
   * Crash rollbacks of the bundle on folded days, which keep no binary
   * version. They raise the rate but are not reports, so they can block a
   * step and never allow one.
   */
  unattributedFailed: number;
}

export function decidePhasedRollout(
  policy: PhasedRolloutPolicy,
  release: RolloutContext,
  counts: PhasedRolloutCounts | null,
  now: Date,
): PhasedRolloutDecision {
  const next =
    policy.steps.find((step) => step > release.rolloutPercentage) ?? null;
  const start =
    release.phasedRolloutStepAt ??
    release.processingFinishedAt ??
    release.createdAt;
  const earliest = new Date(start.getTime() + policy.soakMinutes * 60_000);
  const reports = counts ? counts.applied + counts.failed : 0;
  const failed = counts ? counts.failed + counts.unattributedFailed : 0;
  const health = counts
    ? { reports, rate: failed ? failed / (counts.applied + failed) : 0 }
    : null;
  const blockers: string[] = [];
  const result = (
    state: PhasedRolloutDecision["state"],
  ): PhasedRolloutDecision => ({
    state,
    blockers,
    health,
    next_percentage: state === "not_eligible" ? null : next,
    next_step_earliest_at:
      next && state !== "not_eligible" && !release.advancing ? earliest : null,
    paused_at: release.phasedRolloutPausedAt ?? null,
  });
  if (!policy.enabled || !release.eligible) return result("not_eligible");
  if (release.advancing) return result("advancing");
  if (release.lastJobFailed) blockers.push("last_job_failed");
  if (!next) return result(blockers.length ? "blocked" : "completed");
  if (release.activeJob) blockers.push("active_job");
  if (!health) blockers.push("metrics_unavailable");
  if (release.autoDisableBlocked) blockers.push("auto_disable");
  if (health && health.rate > policy.maxCrashRollbackRate)
    blockers.push("crash_rollback_rate");
  const blocked = blockers.length > 0;
  if (now < earliest) blockers.push("soak");
  if (health && reports < policy.minReports) blockers.push("min_reports");
  if (release.phasedRolloutPausedAt) return result("paused");
  return result(blocked ? "blocked" : "waiting");
}
