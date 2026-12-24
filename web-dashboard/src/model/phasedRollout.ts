import type { PhasedRolloutPolicy } from "./deployment";

export function toPhasedRolloutDraft(policy: PhasedRolloutPolicy) {
  return {
    enabled: policy.enabled,
    steps: policy.steps.join(", "),
    soakMinutes: String(policy.soak_minutes),
    minReports: String(policy.min_reports),
    ratePercent: String(Number((policy.max_crash_rollback_rate * 100).toPrecision(12))),
  };
}

export type PhasedRolloutDraft = ReturnType<typeof toPhasedRolloutDraft>;

export function parsePhasedRolloutDraft(draft: PhasedRolloutDraft, policy: PhasedRolloutPolicy) {
  const steps = draft.steps.split(",").map(Number);
  if (
    !steps.every(
      (step, i) =>
        Number.isInteger(step) && step >= 1 && step <= 100 && (!i || step > steps[i - 1]!),
    )
  ) {
    return {
      ok: false,
      field: "steps",
      message: "Enter increasing whole percentages from 1 to 100, separated by commas.",
    } as const;
  }
  const soak = Number(draft.soakMinutes);
  if (!draft.soakMinutes.trim() || !Number.isInteger(soak) || soak < 0 || soak > 2147483647) {
    return {
      ok: false,
      field: "soakMinutes",
      message: "Enter a whole number from 0 to 2147483647.",
    } as const;
  }
  const reports = Number(draft.minReports);
  if (!Number.isSafeInteger(reports) || reports < 1) {
    return { ok: false, field: "minReports", message: "Enter a whole number, 1 or more." } as const;
  }
  const percent = Number(draft.ratePercent);
  if (!draft.ratePercent.trim() || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    return {
      ok: false,
      field: "ratePercent",
      message: "Enter a percentage from 0 to 100.",
    } as const;
  }
  const rate =
    draft.ratePercent === toPhasedRolloutDraft(policy).ratePercent
      ? policy.max_crash_rollback_rate
      : percent / 100;
  return {
    ok: true,
    value: {
      enabled: draft.enabled,
      steps,
      soak_minutes: soak,
      min_reports: reports,
      max_crash_rollback_rate: rate,
    },
    dirty:
      draft.enabled !== policy.enabled ||
      steps.join() !== policy.steps.join() ||
      soak !== policy.soak_minutes ||
      reports !== policy.min_reports ||
      rate !== policy.max_crash_rollback_rate,
  } as const;
}
