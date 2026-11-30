// Wire-shape DTOs derived from server/src/domain/types.ts @ 25b9477
// Metrics counters are hash-keyed on the server: releases that share a
// target_package_hash report identical counter values.

export interface ReleaseMetrics {
  active: number;
  downloaded: number;
  failed: number;
  /** Failed counts keyed by client-reported reason; unreported → "unknown". Values sum to `failed`. */
  failureReasons: Record<string, number>;
  /**
   * How many of each reason's failures carried a payload — the reasons whose
   * drill-down has something to show. Reasons with none are absent.
   */
  failureReasonDetailCounts: Record<string, number>;
  /** Failed counts nested by reason → subtype; failures without a valid subtype are omitted. */
  failureSubtypes: Record<string, Record<string, number>>;
  /**
   * Per reason, failures without a valid subtype, as the server counted them;
   * reasons with none are absent. Null from servers older than the field.
   */
  failureSubtypeUnspecifiedCounts: Record<string, number> | null;
  /** Ready count, including historical Installed events; retained wire key. */
  installed: number;
  /** Applied count, including historical Success events; retained wire key. */
  success: number;
}

export interface ReleaseDeliveryLane {
  downloads: number;
  sizeBytes: number | null;
}

/**
 * Patch vs full-bundle mix for one release. `patch` is the diff from a
 * release: its size is the one-step jump (previous published release in the
 * explicit binary-version chain) and its downloads count every patch of this
 * package from a release. `embeddedPatch` is the diff from the binary
 * version's embedded bundle; null when the server does not split it out.
 * Absent on list endpoints; present on the single-release read.
 */
export interface ReleaseDelivery {
  embeddedPatch: ReleaseDeliveryLane | null;
  fullBundle: ReleaseDeliveryLane;
  patch: ReleaseDeliveryLane & {
    fromReleaseLabel: string | null;
  };
}

/** True when the delivery payload has a size or a download count to show. */
export function hasDeliveryData(
  delivery: ReleaseDelivery | null,
): delivery is ReleaseDelivery {
  if (delivery === null) {
    return false;
  }

  return (
    delivery.fullBundle.downloads > 0 ||
    delivery.patch.downloads > 0 ||
    delivery.fullBundle.sizeBytes !== null ||
    delivery.patch.sizeBytes !== null ||
    (delivery.embeddedPatch !== null &&
      (delivery.embeddedPatch.downloads > 0 ||
        delivery.embeddedPatch.sizeBytes !== null))
  );
}

export interface FailureSubtypeShare {
  /** Raw subtype value, or null for the unspecified remainder row. */
  subtype: string | null;
  /** Human-readable label for known subtypes, raw value otherwise, or "Unspecified". */
  label: string;
  count: number;
  /** This subtype's share of its parent reason's failures as a 0..1 fraction. */
  share: number;
}

export interface FailureReasonShare {
  reason: string;
  /** Human-readable label for the known reason taxonomy; raw reason otherwise. */
  label: string;
  count: number;
  /** This reason's share of all failures as a 0..1 fraction. */
  share: number;
  /**
   * True when at least one of this reason's failures carried a payload, so a
   * drill-down has something to show. False makes the row inert — offering to
   * open a dialog that can only say "nothing reported" is a dead end.
   */
  hasDetail: boolean;
  /** Non-empty only when at least one positive subtype count exists for this reason. */
  subtypes: FailureSubtypeShare[];
}

// Reason taxonomy from client/specs/metrics/Spec.md §`Failed` Event Reason
// Values; "unknown" is the server-side bucket for events without a reason.
const FAILURE_REASON_LABELS: Record<string, string> = {
  install_fail: "Install failed",
  integrity: "Integrity check failed",
  invalid_manifest: "Invalid manifest",
  missing_binary_version: "Missing binary version",
  network: "Network error",
  signature_verification: "Signature verification failed",
  unknown: "Unknown reason",
};

const FAILURE_SUBTYPE_LABELS: Record<string, string> = {
  crash_rollback: "Crash rollback",
};

/**
 * Failure breakdown sorted by count (desc), ties by reason for a stable
 * order. Empty when no failures were reported.
 */
export function failureReasonShares(
  metrics: ReleaseMetrics,
): FailureReasonShare[] {
  const entries = Object.entries(metrics.failureReasons).filter(
    ([, count]) => count > 0,
  );
  let totalCount = 0;
  for (const [, count] of entries) {
    totalCount += count;
  }

  return entries
    .sort(([reasonA, countA], [reasonB, countB]) =>
      countB !== countA ? countB - countA : reasonA.localeCompare(reasonB),
    )
    .map(([reason, count]) => {
      const detailCount = Object.hasOwn(metrics.failureReasonDetailCounts, reason)
        ? metrics.failureReasonDetailCounts[reason]
        : 0;
      const rawSubtypes = Object.hasOwn(metrics.failureSubtypes, reason)
        ? metrics.failureSubtypes[reason]
        : undefined;
      const subtypeEntries = rawSubtypes
        ? Object.entries(rawSubtypes)
            .filter(([, subCount]) => subCount > 0)
            .sort(([subA, countA], [subB, countB]) =>
              countB !== countA ? countB - countA : subA.localeCompare(subB),
            )
        : [];
      const subtypes: FailureSubtypeShare[] = subtypeEntries.map(
        ([subtype, subCount]) => ({
          subtype,
          label: failureSubtypeLabel(subtype),
          count: subCount,
          share: subCount / count,
        }),
      );
      if (subtypes.length > 0) {
        const unspecifiedCount = unspecifiedFailureCount(
          metrics,
          reason,
          count,
          subtypeEntries,
        );
        if (unspecifiedCount > 0) {
          subtypes.push({
            subtype: null,
            label: "Unspecified",
            count: unspecifiedCount,
            share: unspecifiedCount / count,
          });
        }
      }

      return {
        reason,
        label: failureReasonLabel(reason),
        count,
        share: totalCount === 0 ? 0 : count / totalCount,
        hasDetail: detailCount > 0,
        subtypes,
      };
    });
}

function unspecifiedFailureCount(
  metrics: ReleaseMetrics,
  reason: string,
  reasonCount: number,
  subtypeEntries: Array<[string, number]>,
): number {
  const fromServer = metrics.failureSubtypeUnspecifiedCounts;
  if (fromServer !== null) {
    return Object.hasOwn(fromServer, reason) ? fromServer[reason] : 0;
  }
  let subtypeSum = 0;
  for (const [, subCount] of subtypeEntries) {
    subtypeSum += subCount;
  }
  return reasonCount - subtypeSum;
}

// --- Failure detail (PROTOCOL.md §Metric Event `Failed` Payload) -------------

/**
 * Failures sharing one `payload.code`. `code` is null for failures reported
 * without a decodable payload: SDKs older than the payload contract and
 * malformed blobs both land in that bucket.
 *
 * The bucket's detail (distributions, raw events) is fetched only when a
 * reader opens it, so a code nobody opens costs nothing beyond this row.
 */
export interface FailureCodeBreakdown {
  code: string | null;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

/** Human-readable label for a reason; falls back to the raw value. */
export function failureReasonLabel(reason: string): string {
  return Object.hasOwn(FAILURE_REASON_LABELS, reason)
    ? FAILURE_REASON_LABELS[reason]
    : reason;
}

/** Human-readable label for a failure subtype; falls back to the raw value. */
export function failureSubtypeLabel(subtype: string): string {
  return Object.hasOwn(FAILURE_SUBTYPE_LABELS, subtype)
    ? FAILURE_SUBTYPE_LABELS[subtype]
    : subtype;
}

export interface FailureCodeLabel {
  /** True when the text is a machine code, so callers can render it in mono. */
  isCode: boolean;
  text: string;
}

/**
 * Display label for a payload code.
 *
 * `network` codes are HTTP statuses (PROTOCOL.md §Metric Event `Failed`
 * Payload), where `"0"` is the sentinel for "the request produced no HTTP
 * response". Both sentinels are spelled out rather than shown raw: a bare `0`
 * in a column of counts reads as a count, not as a status.
 *
 * Reasons whose payload schema is not yet defined fall through to the raw
 * code, so a new schema renders sensibly before this function knows about it.
 */
export function failureCodeLabel(
  reason: string,
  code: string | null,
): FailureCodeLabel {
  if (code === null) {
    return { isCode: false, text: "No code reported" };
  }

  if (reason !== "network") {
    return { isCode: true, text: code };
  }

  return code === "0"
    ? { isCode: false, text: "No HTTP response" }
    : { isCode: true, text: `HTTP ${code}` };
}

export interface FailureCodeShare extends FailureCodeBreakdown {
  /** This code's share of the reason's failures as a 0..1 fraction. */
  share: number;
}

/**
 * Per-code shares within one reason, preserving the server's count-desc order.
 * The denominator is the reason's own total from the counters card.
 */
export function failureCodeShares(
  codes: FailureCodeBreakdown[],
  reasonTotal: number,
): FailureCodeShare[] {
  return codes.map((code) => ({
    ...code,
    share: reasonTotal === 0 ? 0 : code.count / reasonTotal,
  }));
}

/** One bar in a code bucket's distribution chart. */
export interface FailureDistributionEntry {
  count: number;
  value: string;
}

/**
 * A code bucket's top value distributions, aggregated over the whole bucket
 * rather than over the event pages the reader has scrolled in. A chart derived
 * from the loaded pages would describe the newest N events and would keep
 * shifting as the reader scrolls, which is the opposite of what a distribution
 * is for.
 */
export interface FailureDistribution {
  /** Distinct `payload.android_previous_process_exit` values; empty off Android. */
  exitReasons: FailureDistributionEntry[];
  /** Distinct `payload.message` values, highest count first. */
  messages: FailureDistributionEntry[];
  /** Events in the bucket, so percentages account for the untruncated tail. */
  total: number;
}

/** One raw `Failed` event inside a code bucket. */
export interface FailureEvent {
  androidPreviousProcessExit: string | null;
  deviceId: string;
  emittedAt: string;
  id: string;
  message: string | null;
}

/**
 * One keyset page of raw events. The cursor is opaque to the dashboard: it
 * encodes `(emitted_at, id)` so a page boundary stays put while new events
 * keep arriving, which an offset cannot do on a continuously written table.
 */
export interface FailureEventPage {
  events: FailureEvent[];
  /** Null once the last page has been served. */
  nextCursor: string | null;
}

export interface FailureDistributionBar extends FailureDistributionEntry {
  /** Share of the whole bucket, 0..1 — the figure written out. */
  share: number;
  /** Width relative to the largest bar, 0..1 — the figure drawn. */
  width: number;
}

/**
 * Prepares distribution entries for drawing.
 *
 * The width is relative to the largest entry while the percentage stays
 * relative to the bucket. Drawing to the total instead would flatten every bar
 * into an unreadable sliver whenever one value dominates, and one value
 * dominating is the common case for a failure code.
 */
export function failureDistributionBars(
  entries: readonly FailureDistributionEntry[],
  total: number,
): FailureDistributionBar[] {
  let max = 0;
  for (const entry of entries) {
    max = Math.max(max, entry.count);
  }

  return entries.map((entry) => ({
    ...entry,
    share: total === 0 ? 0 : entry.count / total,
    width: max === 0 ? 0 : entry.count / max,
  }));
}

export interface ActiveVersionEntry {
  label: string;
  targetPackageHash: string;
  metrics: ReleaseMetrics;
}

export interface ActiveVersionShare {
  label: string;
  targetPackageHash: string;
  active: number;
  /** This hash's share of total active installs as a 0..1 fraction (0 when no active installs). */
  share: number;
}

/**
 * Active-install distribution grouped by `targetPackageHash`.
 *
 * Counters are hash-keyed, so entries sharing a hash carry identical counts —
 * each hash is counted exactly once. The first entry seen for a hash provides
 * its label (newest-first inputs therefore label groups by their latest
 * release). Input order is preserved in the output.
 */
export function activeVersionDistribution(
  entries: ActiveVersionEntry[],
): ActiveVersionShare[] {
  const byHash = new Map<string, { active: number; label: string }>();

  for (const entry of entries) {
    if (!byHash.has(entry.targetPackageHash)) {
      byHash.set(entry.targetPackageHash, {
        active: entry.metrics.active,
        label: entry.label,
      });
    }
  }

  let totalActive = 0;
  for (const group of byHash.values()) {
    totalActive += group.active;
  }

  return [...byHash.entries()].map(([targetPackageHash, group]) => ({
    label: group.label,
    targetPackageHash,
    active: group.active,
    share: totalActive === 0 ? 0 : group.active / totalActive,
  }));
}
