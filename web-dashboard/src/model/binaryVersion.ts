import {
  describeChainChange,
  describeDeliveryChange,
  type DeliveryChangeRelease,
} from "@codemagic/patch-shared";

import type { KnownFramework } from "./framework";

export type BinaryVersionSource = "registered" | "inferred";
export type BinaryVersionValueSource = "artifact" | "project" | "flag";
export type BinaryVersionPlatform = "ios" | "android";

export const BINARY_VERSION_PLATFORM_LABEL: Record<
  BinaryVersionPlatform,
  string
> = { android: "Android", ios: "iOS" };

export interface BinaryVersionRecord {
  id: string;
  deploymentId: string;
  binaryVersion: string;
  fingerprint: string | null;
  source: BinaryVersionSource;
  engine: string | null;
  expansionFloor: string | null;
  registeredBy: string | null;
  fingerprintSource: BinaryVersionValueSource | null;
  versionSource: BinaryVersionValueSource | null;
  artifactSha256: string | null;
  buildNumber: string | null;
  buildTime: string | null;
  checkoutCommit: string | null;
  checkoutDirty: boolean | null;
  embeddedPackageHash: string | null;
  /** Bytes of the stored zip. */
  embeddedBundleSize: number | null;
  embeddedFileCount: number | null;
  /** The store build's platform; null when the server has not recorded one. */
  platform: BinaryVersionPlatform | null;
  createdAt: string;
  updatedAt: string;
}

export interface BinaryVersionCurrentRelease {
  id: string;
  releaseLabel: string;
  status: string;
  targetPackageHash: string | null;
  createdAt: string;
}

export interface BinaryVersionListEntry extends BinaryVersionRecord {
  registeredByEmail: string | null;
  currentRelease: BinaryVersionCurrentRelease | null;
}

export interface BinaryVersionDeliveryReleaseRef {
  id: string;
  isMandatory: boolean;
  releaseLabel: string;
}

export interface BinaryVersionDeliveryChange {
  binaryVersion: string;
  head: {
    before: BinaryVersionDeliveryReleaseRef | null;
    after: BinaryVersionDeliveryReleaseRef | null;
  };
  fallback: {
    before: BinaryVersionDeliveryReleaseRef | null;
    after: BinaryVersionDeliveryReleaseRef | null;
  };
}

export interface BinaryVersionChainChange {
  binaryVersion: string;
  added: BinaryVersionDeliveryReleaseRef[];
  removed: BinaryVersionDeliveryReleaseRef[];
}

export interface BinaryVersionReconcile {
  release: BinaryVersionDeliveryReleaseRef;
  chainChanges: BinaryVersionChainChange[];
}

/**
 * A Capacitor app registers its embedded bundle, not a fingerprint: its
 * `inferred` rows only carry the `binary-version:` label a release sends.
 */
export function binaryVersionSourceLabel(
  source: BinaryVersionSource,
  framework: KnownFramework,
): string {
  return framework === "capacitor" && source === "inferred"
    ? "not registered"
    : source;
}

/**
 * Collapsed-row summary. A row that is not `registered` has not had its store
 * build registered, whether the table chip says "inferred" or "not registered".
 */
export function binaryVersionListSummary(
  entries: readonly Pick<BinaryVersionRecord, "source">[],
): string {
  const total = entries.length;
  const versions = total === 1 ? "1 version" : `${total} versions`;
  const unregistered = entries.filter(
    (entry) => entry.source !== "registered",
  ).length;
  if (unregistered === 0) {
    return versions;
  }
  if (unregistered === total) {
    return total === 1
      ? "1 version, not registered"
      : `${versions}, none registered`;
  }
  const notRegistered =
    unregistered === 1 ? "1 not registered" : `${unregistered} not registered`;
  return `${versions}, ${notRegistered}`;
}

export interface BinaryVersionRemoval {
  description: string;
  /** Whether the removed row has a stored embedded bundle. */
  hasEmbeddedBundle: boolean;
  /** What the next release for the version does once this entry is gone. */
  nextReleaseEffect: "record-fingerprint" | "show-not-registered" | null;
}

/** What the Remove dialog says goes, from what the row has. */
export function describeBinaryVersionRemoval(
  row: Pick<BinaryVersionRecord, "embeddedPackageHash" | "fingerprint">,
  framework: KnownFramework,
): BinaryVersionRemoval {
  const hasFingerprint = framework !== "capacitor" && row.fingerprint !== null;
  const hasBundle = row.embeddedPackageHash !== null;
  const stored =
    hasFingerprint && hasBundle
      ? "fingerprint and embedded bundle"
      : hasFingerprint
        ? "fingerprint entry"
        : hasBundle
          ? "embedded bundle"
          : null;
  return {
    description:
      stored === null
        ? "Removes the entry for this binary version."
        : `Removes the stored ${stored} for this binary version.`,
    hasEmbeddedBundle: hasBundle,
    nextReleaseEffect:
      framework === "capacitor"
        ? "show-not-registered"
        : hasFingerprint
          ? "record-fingerprint"
          : null,
  };
}

const NO_RELEASE_CHANGES_LINE = "No changes to which releases are offered.";

export function formatDeliveryChangeLines(
  changes: readonly BinaryVersionDeliveryChange[],
): string[] {
  if (changes.length === 0) {
    return [NO_RELEASE_CHANGES_LINE];
  }

  return changes.map((change) => {
    const clause = describeDeliveryChange({
      binaryVersion: change.binaryVersion,
      fallback: {
        after: toDeliveryChangeRelease(change.fallback.after),
        before: toDeliveryChangeRelease(change.fallback.before),
      },
      head: {
        after: toDeliveryChangeRelease(change.head.after),
        before: toDeliveryChangeRelease(change.head.before),
      },
    });
    return toSentence(clause);
  });
}

/** What the Remove dialog lists for a preview. */
export function formatPreviewLines(
  preview: {
    deliveryChanges: readonly BinaryVersionDeliveryChange[];
    reconcile: BinaryVersionReconcile | null;
  },
  options?: { hasEmbeddedBundle?: boolean },
): string[] {
  const lines = [
    ...(preview.deliveryChanges.length > 0
      ? formatDeliveryChangeLines(preview.deliveryChanges)
      : []),
    ...(preview.reconcile?.chainChanges ?? []).flatMap((change) =>
      describeChainChange({
        added: change.added.map(toChainChangeRelease),
        binaryVersion: change.binaryVersion,
        removed: change.removed.map(toChainChangeRelease),
      }).map(toSentence),
    ),
  ];
  if (options?.hasEmbeddedBundle) {
    lines.push(
      "Devices on this build get their first update as a full bundle.",
    );
  }
  return lines.length > 0 ? lines : [NO_RELEASE_CHANGES_LINE];
}

function toSentence(clause: string): string {
  return `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;
}

function toChainChangeRelease(ref: BinaryVersionDeliveryReleaseRef) {
  return { id: ref.id, isMandatory: ref.isMandatory, label: ref.releaseLabel };
}

function toDeliveryChangeRelease(
  ref: BinaryVersionDeliveryReleaseRef | null,
): DeliveryChangeRelease | null {
  return ref === null ? null : { id: ref.id, label: ref.releaseLabel };
}
