import { compare as compareSemver, valid as validSemver } from "semver";

import type {
  BinaryVersionFingerprintSource,
  Release,
  ReleaseId,
  ReleaseTarget,
} from "../domain/types";
import type { ResolvedTarget } from "./types";

export interface FingerprintQualificationRelease {
  createdAt: Date;
  fingerprint: string | null;
}

export interface FingerprintRegistryEntry {
  binaryVersion: string;
  fingerprint: string | null;
  source: BinaryVersionFingerprintSource;
  expansionFloor: Date | null;
  engine?: string | null;
}

/**
 * Single predicate used by both the worker and the API routes to decide
 * whether a release reaches a binary version through its fingerprint.
 */
export function releaseQualifiesForFingerprintTarget(
  release: FingerprintQualificationRelease,
  entry: Pick<FingerprintRegistryEntry, "fingerprint" | "expansionFloor"> | undefined | null,
): boolean {
  if (!entry || entry.fingerprint === null || release.fingerprint === null) {
    return false;
  }

  if (release.fingerprint !== entry.fingerprint) {
    return false;
  }

  if (
    entry.expansionFloor !== null &&
    release.createdAt.getTime() < entry.expansionFloor.getTime()
  ) {
    return false;
  }

  return true;
}

/**
 * The device's own test, shared by the registration and the worker: a release
 * created before the build is older than it and skipped. An unknown build time
 * accepts every release.
 */
export function embeddedBaselineAccepts(
  baseline: { buildTime: Date | null },
  release: { createdAt: Date },
): boolean {
  return (
    baseline.buildTime === null ||
    release.createdAt.getTime() >= baseline.buildTime.getTime()
  );
}

export function targetCountsForVersion(
  target: Pick<ReleaseTarget, "binaryVersion" | "resolutionSource">,
  release: FingerprintQualificationRelease,
  registry: ReadonlyMap<string, Pick<FingerprintRegistryEntry, "fingerprint" | "expansionFloor">>,
): boolean {
  if (target.resolutionSource === "explicit") {
    return true;
  }

  return releaseQualifiesForFingerprintTarget(release, registry.get(target.binaryVersion));
}

export function resolveTargetsForRelease(
  release: Pick<Release, "targetBinaryVersion" | "fingerprint" | "createdAt">,
  registry: ReadonlyMap<string, Pick<FingerprintRegistryEntry, "fingerprint" | "expansionFloor">>,
): ResolvedTarget[] {
  const targets = new Map<string, ResolvedTarget>();
  const explicitBinaryVersion = release.targetBinaryVersion;

  targets.set(explicitBinaryVersion, {
    binaryVersion: explicitBinaryVersion,
    fingerprint: registry.get(explicitBinaryVersion)?.fingerprint ?? release.fingerprint,
    resolutionSource: "explicit",
  });

  for (const [binaryVersion, entry] of registry) {
    if (binaryVersion === explicitBinaryVersion || targets.has(binaryVersion)) {
      continue;
    }

    if (!releaseQualifiesForFingerprintTarget(release, entry)) {
      continue;
    }

    targets.set(binaryVersion, {
      binaryVersion,
      fingerprint: entry.fingerprint,
      resolutionSource: "fingerprint",
    });
  }

  return sortBinaryVersions(targets.keys()).map((binaryVersion) => {
    const target = targets.get(binaryVersion);
    if (!target) {
      throw new Error(`Missing resolved target for binary version ${binaryVersion}`);
    }
    return target;
  });
}

export function collectCountingTargetIdsByVersion(
  activeTargetsByBinaryVersion: ReadonlyMap<string, readonly ReleaseTarget[]>,
  releasesById: ReadonlyMap<ReleaseId, FingerprintQualificationRelease>,
  registry: ReadonlyMap<string, Pick<FingerprintRegistryEntry, "fingerprint" | "expansionFloor">>,
): Map<string, Set<ReleaseId>> {
  const idsByVersion = new Map<string, Set<ReleaseId>>();

  for (const [binaryVersion, targets] of activeTargetsByBinaryVersion) {
    for (const target of targets) {
      const release = releasesById.get(target.releaseId);
      if (!release) {
        continue;
      }

      if (!targetCountsForVersion(target, release, registry)) {
        continue;
      }

      const ids = idsByVersion.get(binaryVersion) ?? new Set<ReleaseId>();
      ids.add(target.releaseId);
      idsByVersion.set(binaryVersion, ids);
    }
  }

  return idsByVersion;
}

export function computeVersionChain(
  binaryVersion: string,
  effectiveReleases: readonly Release[],
  countingTargetIdsByVersion: ReadonlyMap<string, ReadonlySet<ReleaseId>>,
  override?: {
    releaseId: ReleaseId;
    resolvedTargetVersions: ReadonlySet<string>;
  },
): Release[] {
  return effectiveReleases
    .filter((release) =>
      override && release.id === override.releaseId
        ? override.resolvedTargetVersions.has(binaryVersion)
        : countingTargetIdsByVersion.get(binaryVersion)?.has(release.id) ?? false,
    )
    .sort(compareReleasesDesc);
}

export function sortBinaryVersions(versions: Iterable<string>): string[] {
  return [...versions].sort(compareBinaryVersions);
}

// Deterministic ordering of the binary versions in a deployment, used to keep
// the generated manifest / bundle / patch lists in a stable order. Binary
// versions are not required to be semver: semver deployments order by semver
// and opaque tokens fall back to lexical order. The store-update metadata token
// is selected separately by `selectLatestBinaryVersion`, not by this ordering.
export function compareBinaryVersions(left: string, right: string): number {
  const leftIsSemver = validSemver(left) !== null;
  const rightIsSemver = validSemver(right) !== null;
  if (leftIsSemver && rightIsSemver) {
    return compareSemver(left, right);
  }
  if (leftIsSemver !== rightIsSemver) {
    return leftIsSemver ? 1 : -1;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareReleasesDesc(left: Release, right: Release): number {
  const timeDiff = right.createdAt.getTime() - left.createdAt.getTime();
  if (timeDiff !== 0) {
    return timeDiff;
  }
  return right.id < left.id ? -1 : right.id > left.id ? 1 : 0;
}

export function compareReleasesAsc(left: Release, right: Release): number {
  const timeDiff = left.createdAt.getTime() - right.createdAt.getTime();
  if (timeDiff !== 0) {
    return timeDiff;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}
