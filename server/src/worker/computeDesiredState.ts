import type { Release, ReleaseId } from "../domain/types";
import {
  makeBundleInternalKey,
  makeBundlePublicKey,
  makeDeploymentMetaPublicKey,
  makeFallbackManifestPublicKey,
  makeManifestPublicKey,
  makePatchInternalKey,
  makePatchPublicKey,
} from "./artifactKeys";
import {
  collectCountingTargetIdsByVersion,
  compareReleasesAsc,
  compareReleasesDesc,
  computeVersionChain,
  embeddedBaselineAccepts,
  resolveTargetsForRelease,
  sortBinaryVersions,
} from "./binaryVersionEligibility";
import { selectLatestBinaryVersion } from "./binaryVersionPrecedence";
import type {
  DesiredBundle,
  DesiredBundlePublicKey,
  DesiredDeploymentMetaDraft,
  DesiredManifestDraft,
  DesiredPatch,
  DesiredStateDraft,
  EmbeddedBundleSource,
  KnownHashSet,
  ManifestContentDraft,
  PreviousPackageInfoDraft,
  ReconcileContext,
  ResolvedTarget,
} from "./types";

export function computeDesiredState(context: ReconcileContext): DesiredStateDraft {
  return planDesiredState(context).draft;
}

/**
 * The current embedded baselines this job would build a patch from if their
 * stored bundles are there, so the job checks those and no others. A baseline
 * whose hash is a release's has that release as its source and needs no check.
 */
export function listEmbeddedBundleSources(context: ReconcileContext): EmbeddedBundleSource[] {
  const candidates = new Map<string, EmbeddedBundleSource>();
  for (const target of resolveReconcileTargets(context)) {
    const entry = context.binaryVersionRegistry.get(target.binaryVersion);
    if (entry?.embeddedPackageHash && entry.embeddedBundleId) {
      candidates.set(target.binaryVersion, {
        binaryVersion: target.binaryVersion,
        bundleId: entry.embeddedBundleId,
        packageHash: entry.embeddedPackageHash,
      });
    }
  }
  if (candidates.size === 0) {
    return [];
  }

  const { draft, knownHashSets } = planDesiredState({
    ...context,
    embeddedBundlesPresent: new Set(candidates.keys()),
  });
  const sources = new Map<string, EmbeddedBundleSource>();
  for (const patch of draft.patches) {
    const candidate = candidates.get(patch.binaryVersion);
    if (
      candidate?.packageHash === patch.fromPackageHash &&
      !knownHashSets.get(patch.binaryVersion)?.releaseHashes.includes(candidate.packageHash)
    ) {
      sources.set(candidate.binaryVersion, candidate);
    }
  }

  return sortBinaryVersions(sources.keys()).map((binaryVersion) => sources.get(binaryVersion)!);
}

function planDesiredState(context: ReconcileContext): {
  draft: DesiredStateDraft;
  knownHashSets: Map<string, KnownHashSet>;
} {
  const targetPackageHash = requireTargetPackageHash(context);
  const releasesById = new Map<ReleaseId, Release>(
    context.publishedReleases.map((release) => [release.id, release]),
  );
  const countingActiveTargetIdsByVersion = collectCountingTargetIdsByVersion(
    context.activeTargetsByBinaryVersion,
    releasesById,
    context.binaryVersionRegistry,
  );
  const historicalTargetIdsByVersion = collectTargetIdsByVersion(
    context.historicalTargetsByBinaryVersion,
  );
  const resolvedTargets = resolveReconcileTargets(context);
  const resolvedTargetVersions = new Set(resolvedTargets.map((target) => target.binaryVersion));
  const effectiveReleases = buildEffectivePublishedReleases(context);
  const effectiveVersions = collectEffectiveVersions(
    context,
    effectiveReleases,
    countingActiveTargetIdsByVersion,
    resolvedTargetVersions,
  );
  const previousActiveVersions = new Set(
    context.previousActiveTargets.map((target) => target.binaryVersion),
  );
  const manifestVersions = sortBinaryVersions(
    new Set([...effectiveVersions, ...previousActiveVersions]),
  );

  const chainsByVersion = new Map<string, Release[]>();
  const knownHashSets = new Map<string, KnownHashSet>();
  for (const binaryVersion of sortBinaryVersions(
    new Set([...resolvedTargetVersions, ...manifestVersions]),
  )) {
    const chain = computeVersionChain(
      binaryVersion,
      effectiveReleases,
      countingActiveTargetIdsByVersion,
      {
        releaseId: context.release.id,
        resolvedTargetVersions,
      },
    );
    chainsByVersion.set(binaryVersion, chain);
    knownHashSets.set(
      binaryVersion,
      buildKnownHashSet(
        context,
        binaryVersion,
        historicalTargetIdsByVersion,
        resolvedTargetVersions,
        chain[0] ?? null,
      ),
    );
  }

  const desiredBundle = buildDesiredBundle(
    context,
    targetPackageHash,
    resolvedTargets,
  );
  const desiredPatches = buildDesiredPatches(
    context,
    targetPackageHash,
    resolvedTargets,
    knownHashSets,
    countingActiveTargetIdsByVersion,
  );
  const patchLookup = new Set(desiredPatches.map((patch) => makePatchLookupKey(patch)));
  const desiredManifests = buildDesiredManifests(
    context,
    manifestVersions,
    chainsByVersion,
    knownHashSets,
    patchLookup,
  );
  const desiredDeploymentMeta = buildDesiredDeploymentMeta(context, effectiveVersions);

  return {
    draft: {
      bundle: desiredBundle,
      deploymentMeta: desiredDeploymentMeta,
      manifests: desiredManifests,
      patches: desiredPatches,
    },
    knownHashSets,
  };
}

function requireTargetPackageHash(context: ReconcileContext): string {
  if (!context.release.targetPackageHash) {
    throw new Error("computeDesiredState requires release.targetPackageHash to be set");
  }

  return context.release.targetPackageHash;
}

export function resolveReconcileTargets(context: ReconcileContext): ResolvedTarget[] {
  return resolveTargetsForRelease(context.release, context.binaryVersionRegistry);
}

function collectTargetIdsByVersion(
  targetsByBinaryVersion: Map<string, { releaseId: ReleaseId }[]>,
): Map<string, Set<ReleaseId>> {
  const idsByVersion = new Map<string, Set<ReleaseId>>();

  for (const [binaryVersion, targets] of targetsByBinaryVersion) {
    const ids = idsByVersion.get(binaryVersion) ?? new Set<ReleaseId>();
    for (const target of targets) {
      ids.add(target.releaseId);
    }
    idsByVersion.set(binaryVersion, ids);
  }

  return idsByVersion;
}

function buildEffectivePublishedReleases(context: ReconcileContext): Release[] {
  const releases = context.publishedReleases.filter(
    (release) => release.id !== context.release.id && release.status === "published",
  );

  if (shouldServeCurrentRelease(context)) {
    releases.push(context.release);
  }

  return releases.sort(compareReleasesDesc);
}

function shouldServeCurrentRelease(context: ReconcileContext): boolean {
  const { job, release } = context;

  if (job.triggerType === "release_enabled" && release.status === "disabled") {
    return true;
  }

  return (
    release.status === "uploaded" ||
    release.status === "processing" ||
    release.status === "published"
  );
}

function collectEffectiveVersions(
  context: ReconcileContext,
  effectiveReleases: Release[],
  countingActiveTargetIdsByVersion: Map<string, Set<ReleaseId>>,
  resolvedTargetVersions: Set<string>,
): Set<string> {
  const versions = new Set<string>();

  for (const release of effectiveReleases) {
    if (release.id === context.release.id) {
      for (const binaryVersion of resolvedTargetVersions) {
        versions.add(binaryVersion);
      }
      continue;
    }

    for (const [binaryVersion, releaseIds] of countingActiveTargetIdsByVersion) {
      if (releaseIds.has(release.id)) {
        versions.add(binaryVersion);
      }
    }
  }

  return versions;
}

function buildKnownHashSet(
  context: ReconcileContext,
  binaryVersion: string,
  historicalTargetIdsByVersion: Map<string, Set<ReleaseId>>,
  resolvedTargetVersions: Set<string>,
  head: Release | null,
): KnownHashSet {
  const hashes = new Set<string>();
  const historicalReleases = getHistoricalChainReleases(
    context,
    binaryVersion,
    historicalTargetIdsByVersion,
  );
  const historicalSourceHashes: string[] = [];

  if (resolvedTargetVersions.has(binaryVersion) && context.release.targetPackageHash) {
    hashes.add(context.release.targetPackageHash);
  }

  for (const release of historicalReleases) {
    if (!release.targetPackageHash) {
      continue;
    }

    hashes.add(release.targetPackageHash);
    if (release.id === context.release.id) {
      continue;
    }
    if (!historicalSourceHashes.includes(release.targetPackageHash)) {
      historicalSourceHashes.push(release.targetPackageHash);
    }
  }

  const releaseHashes = [...hashes].sort();

  // A recorded hash keeps its manifest current, also once its baseline is
  // retired or the head becomes a release older than the build.
  for (const hash of context.recordedEmbeddedHashesByBinaryVersion.get(binaryVersion) ?? []) {
    hashes.add(hash);
  }
  const baseline = currentEmbeddedBaseline(context, binaryVersion);
  if (baseline && head && embeddedBaselineAccepts(baseline, head)) {
    hashes.add(baseline.embeddedPackageHash);
  }

  const patchEligibleHashes = new Set<string>();
  const patchWindow = context.patchWindow;
  const eligibleReleaseHashes =
    patchWindow === null
      ? historicalSourceHashes
      : historicalSourceHashes.slice(0, patchWindow);
  for (const hash of eligibleReleaseHashes) {
    patchEligibleHashes.add(hash);
  }

  const knownHashSet: KnownHashSet = {
    binaryVersion,
    hashes: [...hashes].sort(),
    patchEligibleHashes: [],
    releaseHashes,
  };
  // The current baseline is a patch source whatever the patch window is.
  if (
    baseline &&
    embeddedBaselineAccepts(baseline, context.release) &&
    isKnownPatchSource(context, knownHashSet, baseline.embeddedPackageHash)
  ) {
    patchEligibleHashes.add(baseline.embeddedPackageHash);
  }
  knownHashSet.patchEligibleHashes = [...patchEligibleHashes].sort();

  return knownHashSet;
}

function currentEmbeddedBaseline(
  context: ReconcileContext,
  binaryVersion: string,
): { buildTime: Date | null; embeddedPackageHash: string } | null {
  const entry = context.binaryVersionRegistry.get(binaryVersion);
  return entry?.embeddedPackageHash
    ? { buildTime: entry.buildTime, embeddedPackageHash: entry.embeddedPackageHash }
    : null;
}

/**
 * A known hash a patch can be built from: a release's, or the current
 * baseline's while its stored bundle is there. A retired baseline has none.
 */
function isKnownPatchSource(
  context: ReconcileContext,
  knownHashSet: KnownHashSet,
  hash: string,
): boolean {
  if (!knownHashSet.hashes.includes(hash)) {
    return false;
  }
  if (knownHashSet.releaseHashes.includes(hash)) {
    return true;
  }

  return (
    currentEmbeddedBaseline(context, knownHashSet.binaryVersion)?.embeddedPackageHash === hash &&
    context.embeddedBundlesPresent.has(knownHashSet.binaryVersion)
  );
}

function getHistoricalChainReleases(
  context: ReconcileContext,
  binaryVersion: string,
  historicalTargetIdsByVersion: Map<string, Set<ReleaseId>>,
): Release[] {
  const ids = historicalTargetIdsByVersion.get(binaryVersion);
  if (!ids) {
    return [];
  }

  return context.publishedReleases
    .filter((release) => ids.has(release.id))
    .sort(compareReleasesDesc);
}

function buildDesiredBundle(
  context: ReconcileContext,
  targetPackageHash: string,
  resolvedTargets: ResolvedTarget[],
): DesiredBundle | null {
  if (!context.bundleSource) {
    return null;
  }

  const publicKeys: DesiredBundlePublicKey[] = resolvedTargets.map((target) => ({
    binaryVersion: target.binaryVersion,
    key: makeBundlePublicKey(
      context.deployment.deploymentKey,
      target.binaryVersion,
      targetPackageHash,
    ),
  }));

  return {
    internalKey: makeBundleInternalKey(context.release.id),
    publicKeys,
    releaseId: context.release.id,
  };
}

function buildDesiredPatches(
  context: ReconcileContext,
  targetPackageHash: string,
  resolvedTargets: ResolvedTarget[],
  knownHashSets: Map<string, KnownHashSet>,
  countingActiveTargetIdsByVersion: Map<string, Set<ReleaseId>>,
): DesiredPatch[] {
  const patchesByKey = new Map<string, DesiredPatch>();

  for (const target of resolvedTargets) {
    const knownHashSet = knownHashSets.get(target.binaryVersion);
    if (!knownHashSet) {
      continue;
    }

    for (const fromPackageHash of knownHashSet.patchEligibleHashes) {
      addPatchIfNeeded(
        patchesByKey,
        createPatch(
          context,
          target.binaryVersion,
          fromPackageHash,
          targetPackageHash,
          false,
        ),
      );
    }

    const previousRelease = findPreviousPublishedReleaseForCurrent(
      context,
      target.binaryVersion,
      countingActiveTargetIdsByVersion,
    );
    if (!previousRelease?.targetPackageHash) {
      continue;
    }

    for (const fromPackageHash of rolloutFallbackSourceHashes(
      context,
      knownHashSet,
      previousRelease,
    )) {
      addPatchIfNeeded(
        patchesByKey,
        createPatch(
          context,
          target.binaryVersion,
          fromPackageHash,
          previousRelease.targetPackageHash,
          true,
        ),
      );
    }
  }

  return [...patchesByKey.values()].sort((left, right) =>
    left.publicKey.localeCompare(right.publicKey),
  );
}

function rolloutFallbackSourceHashes(
  context: ReconcileContext,
  knownHashSet: KnownHashSet,
  previousRelease: Release,
): string[] {
  const sources = new Set(knownHashSet.releaseHashes);
  const baseline = currentEmbeddedBaseline(context, knownHashSet.binaryVersion);
  if (
    baseline &&
    embeddedBaselineAccepts(baseline, previousRelease) &&
    isKnownPatchSource(context, knownHashSet, baseline.embeddedPackageHash)
  ) {
    sources.add(baseline.embeddedPackageHash);
  }

  return [...sources].sort();
}

function addPatchIfNeeded(
  patchesByKey: Map<string, DesiredPatch>,
  patch: DesiredPatch | null,
): void {
  if (!patch) {
    return;
  }

  patchesByKey.set(patch.publicKey, patch);
}

function createPatch(
  context: ReconcileContext,
  binaryVersion: string,
  fromPackageHash: string,
  toPackageHash: string,
  isRolloutFallback: boolean,
): DesiredPatch | null {
  if (fromPackageHash === toPackageHash) {
    return null;
  }

  return {
    binaryVersion,
    fromPackageHash,
    internalKey: makePatchInternalKey(
      context.release.id,
      binaryVersion,
      fromPackageHash,
      toPackageHash,
    ),
    isRolloutFallback,
    publicKey: makePatchPublicKey(
      context.deployment.deploymentKey,
      binaryVersion,
      toPackageHash,
      fromPackageHash,
    ),
    releaseId: context.release.id,
    toPackageHash,
  };
}

function findPreviousPublishedReleaseForCurrent(
  context: ReconcileContext,
  binaryVersion: string,
  countingActiveTargetIdsByVersion: Map<string, Set<ReleaseId>>,
): Release | null {
  const ids = countingActiveTargetIdsByVersion.get(binaryVersion);
  if (!ids) {
    return null;
  }

  return (
    context.publishedReleases
      .filter((release) => ids.has(release.id) && release.id !== context.release.id && release.status === "published")
      .sort(compareReleasesDesc)[0] ?? null
  );
}

function buildDesiredManifests(
  context: ReconcileContext,
  manifestVersions: string[],
  chainsByVersion: Map<string, Release[]>,
  knownHashSets: Map<string, KnownHashSet>,
  patchLookup: Set<string>,
): DesiredManifestDraft[] {
  const manifests: DesiredManifestDraft[] = [];

  for (const binaryVersion of manifestVersions) {
    const chain = chainsByVersion.get(binaryVersion) ?? [];
    const latestRelease = chain[0] ?? null;
    const previousRelease = chain[1] ?? null;
    const knownHashSet = knownHashSets.get(binaryVersion);

    if (!knownHashSet) {
      continue;
    }

    manifests.push({
      binaryVersion,
      content: buildManifestContent(
        context,
        binaryVersion,
        null,
        latestRelease,
        previousRelease,
        chain,
        patchLookup,
      ),
      currentPackageHash: null,
      kind: "fallback",
      publicKey: makeFallbackManifestPublicKey(
        context.deployment.deploymentKey,
        binaryVersion,
      ),
    });

    for (const currentPackageHash of knownHashSet.hashes) {
      const content = buildManifestContent(
        context,
        binaryVersion,
        currentPackageHash,
        latestRelease,
        previousRelease,
        chain,
        patchLookup,
      );

      manifests.push({
        binaryVersion,
        content,
        currentPackageHash,
        kind: "primary",
        publicKey: makeManifestPublicKey(
          context.deployment.deploymentKey,
          binaryVersion,
          currentPackageHash,
        ),
      });
    }
  }

  return manifests.sort((left, right) => left.publicKey.localeCompare(right.publicKey));
}

function buildManifestContent(
  context: ReconcileContext,
  binaryVersion: string,
  currentPackageHash: string | null,
  latestRelease: Release | null,
  previousRelease: Release | null,
  chain: Release[],
  patchLookup: Set<string>,
): ManifestContentDraft {
  if (!latestRelease?.targetPackageHash) {
    return {
      isMandatory: false,
      releaseNotes: null,
      rolloutPercentage: 100,
      targetPackageHash: null,
    };
  }

  const content: ManifestContentDraft = {
    bundlePublicKey: makeBundlePublicKey(
      context.deployment.deploymentKey,
      binaryVersion,
      latestRelease.targetPackageHash,
    ),
    isMandatory: computeMandatoryFlag(currentPackageHash, latestRelease, chain),
    releaseLabel: latestRelease.releaseLabel,
    releaseNotes: latestRelease.releaseNotes,
    releasedAt: latestRelease.createdAt.toISOString(),
    rolloutPercentage: latestRelease.rolloutPercentage,
    targetPackageHash: latestRelease.targetPackageHash,
  };

  if (
    currentPackageHash !== null &&
    currentPackageHash !== latestRelease.targetPackageHash &&
    patchLookup.has(
      makePatchLookupKeyFromParts(
        binaryVersion,
        currentPackageHash,
        latestRelease.targetPackageHash,
      ),
    )
  ) {
    content.patchPublicKey = makePatchPublicKey(
      context.deployment.deploymentKey,
      binaryVersion,
      latestRelease.targetPackageHash,
      currentPackageHash,
    );
  }

  if (latestRelease.signature) {
    content.signature = latestRelease.signature;
  }

  const previousPackageInfo = buildPreviousPackageInfo(
    context,
    binaryVersion,
    currentPackageHash,
    previousRelease,
    chain,
    patchLookup,
  );
  if (previousPackageInfo) {
    content.previousPackageInfo = previousPackageInfo;
  }

  return content;
}

function buildPreviousPackageInfo(
  context: ReconcileContext,
  binaryVersion: string,
  currentPackageHash: string | null,
  previousRelease: Release | null,
  chain: Release[],
  patchLookup: Set<string>,
): PreviousPackageInfoDraft | undefined {
  if (!previousRelease?.targetPackageHash) {
    return undefined;
  }

  const info: PreviousPackageInfoDraft = {
    bundlePublicKey: makeBundlePublicKey(
      context.deployment.deploymentKey,
      binaryVersion,
      previousRelease.targetPackageHash,
    ),
    isMandatory: computeMandatoryFlag(currentPackageHash, previousRelease, chain),
    packageHash: previousRelease.targetPackageHash,
    releaseLabel: previousRelease.releaseLabel,
    releaseNotes: previousRelease.releaseNotes,
    releasedAt: previousRelease.createdAt.toISOString(),
    rolloutPercentage: previousRelease.rolloutPercentage,
  };

  if (
    currentPackageHash !== null &&
    currentPackageHash !== previousRelease.targetPackageHash &&
    patchLookup.has(
      makePatchLookupKeyFromParts(
        binaryVersion,
        currentPackageHash,
        previousRelease.targetPackageHash,
      ),
    )
  ) {
    info.patchPublicKey = makePatchPublicKey(
      context.deployment.deploymentKey,
      binaryVersion,
      previousRelease.targetPackageHash,
      currentPackageHash,
    );
  }

  if (previousRelease.signature) {
    info.signature = previousRelease.signature;
  }

  return info;
}

function computeMandatoryFlag(
  currentPackageHash: string | null,
  targetRelease: Release,
  chain: Release[],
): boolean {
  const chronologicalChain = [...chain].sort(compareReleasesAsc);
  const targetIndex = chronologicalChain.findIndex((release) => release.id === targetRelease.id);
  if (targetIndex === -1) {
    return targetRelease.isMandatory;
  }

  const currentIndex = chronologicalChain.findIndex(
    (release) => release.targetPackageHash === currentPackageHash,
  );
  const chainSlice =
    currentIndex === -1
      ? chronologicalChain.slice(0, targetIndex + 1)
      : chronologicalChain.slice(currentIndex + 1, targetIndex + 1);

  return chainSlice.some((release) => release.isMandatory) || targetRelease.isMandatory;
}

function buildDesiredDeploymentMeta(
  context: ReconcileContext,
  effectiveVersions: Set<string>,
): DesiredDeploymentMetaDraft {
  const publicKey = makeDeploymentMetaPublicKey(context.deployment.deploymentKey);
  // Clients compare this metadata token with their native binary version by
  // precedence and surface a hint only when it is strictly higher, so we
  // publish the highest comparable binary version. Non-semver but
  // numeric-dotted tokens (e.g. `2024.06`) are valid candidates; opaque tokens
  // are only chosen when no comparable version exists. The comparison semantics
  // live in `binaryVersionPrecedence.ts`.
  const latestBinaryVersion = selectLatestBinaryVersion(effectiveVersions);

  if (!latestBinaryVersion) {
    return {
      content: null,
      publicKey,
    };
  }

  return {
    content: { latestBinaryVersion },
    publicKey,
  };
}

function makePatchLookupKey(patch: DesiredPatch): string {
  return makePatchLookupKeyFromParts(
    patch.binaryVersion,
    patch.fromPackageHash,
    patch.toPackageHash,
  );
}

function makePatchLookupKeyFromParts(
  binaryVersion: string,
  fromPackageHash: string,
  toPackageHash: string,
): string {
  return `${binaryVersion}:${fromPackageHash}:${toPackageHash}`;
}
