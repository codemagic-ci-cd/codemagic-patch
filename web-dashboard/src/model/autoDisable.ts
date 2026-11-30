import type { Release } from "./release";
import { formatCount } from "./format";

export interface AutoDisablePolicy {
  /** Crash-rollback rate in (0, 1] above which the release is disabled; null turns auto-disable off. */
  disableThreshold: number | null;
  enabled: boolean;
  minAgeMinutes: number;
  minReports: number;
  /** Crash-rollback rate in (0, 1] above which `release.health_alert` is sent once; null turns warnings off. */
  warningThreshold: number | null;
}

export const DEFAULT_AUTO_DISABLE_POLICY: AutoDisablePolicy = {
  disableThreshold: 0.5,
  enabled: false,
  minAgeMinutes: 0,
  minReports: 100,
  warningThreshold: null,
};

/** The settings form as typed; numbers stay strings until Save (blank means off). */
export interface AutoDisableDraft {
  disableThresholdPercent: string;
  enabled: boolean;
  minAgeMinutes: string;
  minReports: string;
  warningThresholdPercent: string;
}

export type AutoDisableDraftField =
  | "disableThresholdPercent"
  | "minAgeMinutes"
  | "minReports"
  | "warningThresholdPercent";

function formatThresholdInput(value: number | null): string {
  // 12 significant digits drop float noise (0.29 * 100) and keep any valid value.
  return value === null ? "" : String(Number((value * 100).toPrecision(12)));
}

export function toAutoDisableDraft(policy: AutoDisablePolicy): AutoDisableDraft {
  return {
    disableThresholdPercent: formatThresholdInput(policy.disableThreshold),
    enabled: policy.enabled,
    minAgeMinutes: String(policy.minAgeMinutes),
    minReports: String(policy.minReports),
    warningThresholdPercent: formatThresholdInput(policy.warningThreshold),
  };
}

function parseOptionalThreshold(
  raw: string,
  current: number | null,
): { ok: true; value: number | null } | { ok: false; message: string } {
  if (raw.trim() === "") {
    return { ok: true, value: null };
  }
  const percent = Number(raw);
  if (!Number.isFinite(percent) || !(percent > 0 && percent <= 100)) {
    return {
      message: "Enter a crash-rollback rate above 0% and at most 100%, or leave blank.",
      ok: false,
    };
  }
  return {
    ok: true,
    value:
      current !== null && raw === formatThresholdInput(current)
        ? current
        : percent / 100,
  };
}

/**
 * The server's rules: each threshold blank (off) or in (0, 1], warning < disable
 * when both are set, at least one threshold when enabled, min reports >= 1, min
 * age >= 0. A threshold left as `current` showed it keeps `current`'s exact value.
 */
export function parseAutoDisableDraft(
  draft: AutoDisableDraft,
  current: AutoDisablePolicy,
):
  | { ok: true; value: AutoDisablePolicy }
  | { ok: false; field: AutoDisableDraftField; message: string } {
  const warning = parseOptionalThreshold(
    draft.warningThresholdPercent,
    current.warningThreshold,
  );
  if (!warning.ok) {
    return { field: "warningThresholdPercent", message: warning.message, ok: false };
  }
  const disable = parseOptionalThreshold(
    draft.disableThresholdPercent,
    current.disableThreshold,
  );
  if (!disable.ok) {
    return { field: "disableThresholdPercent", message: disable.message, ok: false };
  }
  if (
    warning.value !== null &&
    disable.value !== null &&
    warning.value >= disable.value
  ) {
    return {
      field: "warningThresholdPercent",
      message: "Warning threshold must be lower than disable threshold.",
      ok: false,
    };
  }
  if (draft.enabled && warning.value === null && disable.value === null) {
    return {
      field: "disableThresholdPercent",
      message: "Set a warning threshold, a disable threshold, or both.",
      ok: false,
    };
  }
  const minReports = Number(draft.minReports);
  if (draft.minReports.trim() === "" || !Number.isInteger(minReports) || minReports < 1) {
    return {
      field: "minReports",
      message: "Enter a whole number, 1 or more.",
      ok: false,
    };
  }
  const minAgeMinutes = Number(draft.minAgeMinutes);
  if (
    draft.minAgeMinutes.trim() === "" ||
    !Number.isInteger(minAgeMinutes) ||
    minAgeMinutes < 0
  ) {
    return {
      field: "minAgeMinutes",
      message: "Enter a whole number, 0 or more.",
      ok: false,
    };
  }
  return {
    ok: true,
    value: {
      disableThreshold: disable.value,
      enabled: draft.enabled,
      minAgeMinutes,
      minReports,
      warningThreshold: warning.value,
    },
  };
}

export function isAutoDisablePolicyEqual(
  a: AutoDisablePolicy,
  b: AutoDisablePolicy,
): boolean {
  return (
    a.disableThreshold === b.disableThreshold &&
    a.enabled === b.enabled &&
    a.minAgeMinutes === b.minAgeMinutes &&
    a.minReports === b.minReports &&
    a.warningThreshold === b.warningThreshold
  );
}

/** A rate as a percentage with at most one decimal ("4.3%"). */
export function formatRatePercent(rate: number): string {
  return `${Math.round(rate * 1000) / 10}%`;
}

export function isAutoDisabled(release: Release): boolean {
  return release.status === "disabled" && release.autoDisabledAt !== null;
}

/** Callout copy for a release the crash-rollback policy disabled. */
export function formatAutoDisabledBanner(release: Release): string {
  if (release.autoDisabledRate === null || release.autoDisabledReports === null) {
    return "Auto-disabled: crash-rollback rate exceeded the deployment threshold.";
  }
  return `Auto-disabled: ${formatRatePercent(release.autoDisabledRate)} crash-rollback rate over ${formatCount(release.autoDisabledReports)} reports.`;
}
