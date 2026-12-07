import type {
  AppPlatform,
  BinaryVersionFingerprintSource,
  BinaryVersionRegistrationValueSource,
  DeploymentId,
  ReleaseId,
  ReleaseJobId,
  ReleaseTargetResolutionSource,
  TeamId,
} from "../domain";
import { findPlatformMismatch } from "../platformMismatch";
import {
  releaseQualifiesForFingerprintTarget,
  resolveTargetsForRelease,
} from "../worker/binaryVersionEligibility";
import { compareBinaryVersionsDescending } from "../worker/binaryVersionPrecedence";
import { isServiceAccountForTeam } from "./deploymentReleaseGates";

export type ReleasePreviewDeployBlockerReason =
  | "permission_denied"
  | "service_account_required";

export type ReleasePreviewSummaryReason =
  | "active_rollout"
  | "duplicate_release"
  | "engine_mismatch"
  | "fingerprint_disagreement"
  | "ok"
  | "platform_mismatch"
  | "promotion_required"
  | "signature_required"
  | "unregistered";

export type ReleasePreviewTargetStatus =
  | "engine_mismatch"
  | "fingerprint_disagreement"
  | "inferred"
  | "matched"
  | "registered"
  | "unknown_fingerprint"
  | "unregistered";

export type ReleasePreviewNativeCompatibilityStatus = "no" | "unsure" | "yes";

export type ReleasePreviewNativeCompatibilityReason =
  | "engine_mismatch"
  | "fingerprint_disagreement"
  | "matched"
  | "no_binary_versions"
  | "no_registered_binary_versions"
  | "target_unregistered"
  | "unknown_fingerprint";

export type ReleasePreviewScope = "latest" | "target";

export interface ReleasePreviewNativeCompatibility {
  comparedCount: number;
  latestContiguousMatches: string[];
  matchingBinaryVersions: string[];
  reason: ReleasePreviewNativeCompatibilityReason;
  scope: ReleasePreviewScope;
  status: ReleasePreviewNativeCompatibilityStatus;
}

export type ReleasePreviewCheck =
  | {
      binaryVersion?: string;
      code: "fingerprint";
      reason?:
        | "engine_mismatch"
        | "fingerprint_disagreement"
        | "no_fingerprint"
        | "unknown_fingerprint"
        | "unregistered";
      status: "blocked" | "not_checked" | "ok" | "warning";
      storedEngine?: string | null;
      storedFingerprint?: string | null;
      storedFingerprintSource?: BinaryVersionRegistrationValueSource | null;
      storedSource?: BinaryVersionFingerprintSource;
    }
  | {
      appPlatform?: AppPlatform;
      code: "platform";
      reason?: "platform_mismatch";
      requestPlatform?: AppPlatform;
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
      releaseId?: ReleaseId;
      releaseLabel?: string;
      rolloutPercentage?: number;
      status: "blocked" | "ok";
    }
  | {
      code: "signature";
      reason?: "signature_required";
      status: "blocked" | "ok";
    }
  | {
      activeJob?: {
        jobId: ReleaseJobId;
        releaseId: ReleaseId;
        status: "queued" | "running";
      };
      code: "active_job";
      reason?: "active_release_job_exists";
      status: "ok" | "warning";
    }
  | {
      code: "duplicate_release";
      latestReleaseId?: ReleaseId;
      latestReleaseLabel?: string;
      reason?: "duplicate_release" | "no_bundle";
      status: "blocked" | "not_checked" | "ok" | "warning";
    };

export interface ReleasePreviewTarget {
  binaryVersion: string;
  embeddedBundle: boolean;
  matches: boolean | null;
  resolutionSource: ReleaseTargetResolutionSource;
}

export interface ReleasePreviewBinaryVersion {
  binaryVersion: string;
  embeddedBundle: boolean;
  engineMatches: boolean | null;
  fingerprintSource: BinaryVersionRegistrationValueSource | null;
  matches: boolean | null;
  source: BinaryVersionFingerprintSource;
  versionSource: BinaryVersionRegistrationValueSource | null;
}

export interface ReleasePreviewDeploymentInfo {
  appId: string;
  appName: string;
  id: DeploymentId;
  name: string;
  platform: AppPlatform | null;
  teamId: string;
}

export interface ReleasePreviewResult {
  binaryVersions: ReleasePreviewBinaryVersion[];
  canDeploy: boolean;
  checks: ReleasePreviewCheck[];
  deployBlockerReason: ReleasePreviewDeployBlockerReason | null;
  deployment: ReleasePreviewDeploymentInfo;
  eligible: boolean;
  hint: string | null;
  matchingBinaryVersions: string[];
  nativeCompatibility: ReleasePreviewNativeCompatibility | null;
  recommendedTargetBinaryVersion: string | null;
  summaryReason: ReleasePreviewSummaryReason;
  targetStatus: ReleasePreviewTargetStatus | null;
  targets: ReleasePreviewTarget[];
}

export interface ReleasePreviewBinaryVersionRow {
  binaryVersion: string;
  embeddedPackageHash: string | null;
  engine: string | null;
  expansionFloor: Date | null;
  fingerprint: string | null;
  fingerprintSource: BinaryVersionRegistrationValueSource | null;
  source: BinaryVersionFingerprintSource;
  versionSource: BinaryVersionRegistrationValueSource | null;
}

export interface EvaluateReleasePreviewInput {
  activeJob: {
    jobId: ReleaseJobId;
    releaseId: ReleaseId;
    status: "queued" | "running";
  } | null;
  activePartialRollout: {
    id: ReleaseId;
    releaseLabel: string;
    rolloutPercentage: number;
  } | null;
  actorOwnerTeamId: string | null;
  binaryVersionRows: readonly ReleasePreviewBinaryVersionRow[];
  blockOnFingerprintMismatch: boolean;
  deployment: ReleasePreviewDeploymentInfo & {
    requireCodeSigning: boolean;
    requirePromotion: boolean;
    requireServiceAccount: boolean;
  };
  duplicateRelease: {
    releaseId: ReleaseId;
    releaseLabel: string;
  } | null;
  fingerprint: string | null;
  fingerprintEngine: string | null;
  noDuplicateReleaseError: boolean;
  now?: Date;
  packageHash: string | null;
  platform: AppPlatform | null;
  signed: boolean;
  targetBinaryVersion: string | null;
}

function hasEngineMismatch(
  storedEngine: string | null,
  releaseEngine: string | null,
): boolean {
  return (
    storedEngine !== null &&
    releaseEngine !== null &&
    storedEngine !== releaseEngine
  );
}

function engineMatchesValue(
  storedEngine: string | null,
  releaseEngine: string | null,
): boolean | null {
  if (storedEngine === null || releaseEngine === null) {
    return null;
  }
  return storedEngine === releaseEngine;
}

export function evaluateReleasePreview(
  input: EvaluateReleasePreviewInput,
): ReleasePreviewResult {
  const now = input.now ?? new Date();
  const sortedRows = [...input.binaryVersionRows].sort((left, right) =>
    compareBinaryVersionsDescending(left.binaryVersion, right.binaryVersion),
  );
  const registry = new Map(
    sortedRows.map((row) => [row.binaryVersion, row] as const),
  );
  const qualificationRelease = {
    createdAt: now,
    fingerprint: input.fingerprint,
  };

  const binaryVersions: ReleasePreviewBinaryVersion[] = sortedRows.map((row) => {
    const engineMismatch = hasEngineMismatch(row.engine, input.fingerprintEngine);
    const engineMatches =
      input.fingerprint === null
        ? null
        : engineMatchesValue(row.engine, input.fingerprintEngine);
    const matches =
      input.fingerprint === null || row.fingerprint === null
        ? null
        : !engineMismatch && row.fingerprint === input.fingerprint;

    return {
      binaryVersion: row.binaryVersion,
      embeddedBundle: row.embeddedPackageHash !== null,
      engineMatches,
      fingerprintSource: row.fingerprintSource,
      matches,
      source: row.source,
      versionSource: row.versionSource,
    };
  });
  const binaryVersionsByVersion = new Map(
    binaryVersions.map((entry) => [entry.binaryVersion, entry] as const),
  );

  // Strict fingerprint matches exclude engine-mismatched rows because hashes
  // from different engines are not guaranteed comparable.
  const matchingBinaryVersions: string[] = [];
  if (input.fingerprint !== null) {
    for (const row of sortedRows) {
      if (
        !hasEngineMismatch(row.engine, input.fingerprintEngine) &&
        releaseQualifiesForFingerprintTarget(qualificationRelease, row)
      ) {
        matchingBinaryVersions.push(row.binaryVersion);
      }
    }
  }

  const registeredRows = sortedRows.filter((row) => row.source === "registered");

  const latestContiguousMatches: string[] = [];
  if (input.fingerprint !== null) {
    for (const row of registeredRows) {
      if (
        row.fingerprint === null ||
        hasEngineMismatch(row.engine, input.fingerprintEngine) ||
        !releaseQualifiesForFingerprintTarget(qualificationRelease, row)
      ) {
        break;
      }
      latestContiguousMatches.push(row.binaryVersion);
    }
  }

  const scope: ReleasePreviewScope =
    input.targetBinaryVersion !== null ? "target" : "latest";
  const targetRow =
    input.targetBinaryVersion !== null
      ? registry.get(input.targetBinaryVersion) ?? null
      : null;

  const nativeCompatibility = computeNativeCompatibility({
    fingerprint: input.fingerprint,
    fingerprintEngine: input.fingerprintEngine,
    latestContiguousMatches,
    matchingBinaryVersions,
    registeredRows,
    scope,
    sortedRows,
    targetRow,
  });

  const targetStatus = computeTargetStatus({
    fingerprint: input.fingerprint,
    fingerprintEngine: input.fingerprintEngine,
    targetBinaryVersion: input.targetBinaryVersion,
    targetRow,
  });

  const recommendedTargetBinaryVersion = computeRecommendedTargetBinaryVersion({
    fingerprint: input.fingerprint,
    latestContiguousMatches,
    matchingBinaryVersions,
    scope,
    targetBinaryVersion: input.targetBinaryVersion,
    targetStatus,
  });

  // `targets` mirrors actual worker delivery (`resolveTargetsForRelease`),
  // which matches fingerprints without checking engine. `matches` on each entry
  // reflects the strict engine-aware comparison from `binaryVersions`.
  const targets: ReleasePreviewTarget[] =
    input.targetBinaryVersion === null
      ? []
      : resolveTargetsForRelease(
          {
            createdAt: now,
            fingerprint: input.fingerprint,
            targetBinaryVersion: input.targetBinaryVersion,
          },
          registry,
        )
          .sort((left, right) =>
            compareBinaryVersionsDescending(
              left.binaryVersion,
              right.binaryVersion,
            ),
          )
          .map((target) => {
            const entry = binaryVersionsByVersion.get(target.binaryVersion);
            return {
              binaryVersion: target.binaryVersion,
              embeddedBundle: entry?.embeddedBundle ?? false,
              matches: entry?.matches ?? null,
              resolutionSource: target.resolutionSource,
            };
          });

  const fingerprintCheck = buildFingerprintCheck({
    blockOnFingerprintMismatch: input.blockOnFingerprintMismatch,
    fingerprint: input.fingerprint,
    fingerprintEngine: input.fingerprintEngine,
    registeredRows,
    scope,
    targetRow,
  });

  const platformMismatch = findPlatformMismatch(
    input.deployment.platform,
    input.platform,
  );
  const platformCheck: ReleasePreviewCheck = platformMismatch
    ? {
        appPlatform: platformMismatch.appPlatform,
        code: "platform",
        reason: "platform_mismatch",
        requestPlatform: platformMismatch.requestPlatform,
        status: "blocked",
      }
    : { code: "platform", status: "ok" };

  const releaseGateCheck: ReleasePreviewCheck = input.deployment.requirePromotion
    ? {
        code: "release_gate",
        reason: "promotion_required",
        status: "blocked",
      }
    : { code: "release_gate", status: "ok" };

  const activeRolloutCheck: ReleasePreviewCheck = input.activePartialRollout
    ? {
        code: "active_rollout",
        reason: "active_rollout_exists",
        releaseId: input.activePartialRollout.id,
        releaseLabel: input.activePartialRollout.releaseLabel,
        rolloutPercentage: input.activePartialRollout.rolloutPercentage,
        status: "blocked",
      }
    : { code: "active_rollout", status: "ok" };

  const signatureCheck: ReleasePreviewCheck =
    input.deployment.requireCodeSigning && !input.signed
      ? {
          code: "signature",
          reason: "signature_required",
          status: "blocked",
        }
      : { code: "signature", status: "ok" };

  const activeJobCheck: ReleasePreviewCheck = input.activeJob
    ? {
        activeJob: input.activeJob,
        code: "active_job",
        reason: "active_release_job_exists",
        status: "warning",
      }
    : { code: "active_job", status: "ok" };

  const duplicateReleaseCheck: ReleasePreviewCheck =
    input.packageHash === null
      ? {
          code: "duplicate_release",
          reason: "no_bundle",
          status: "not_checked",
        }
      : input.duplicateRelease
        ? {
            code: "duplicate_release",
            latestReleaseId: input.duplicateRelease.releaseId,
            latestReleaseLabel: input.duplicateRelease.releaseLabel,
            reason: "duplicate_release",
            status: input.noDuplicateReleaseError ? "warning" : "blocked",
          }
        : { code: "duplicate_release", status: "ok" };

  const checks: ReleasePreviewCheck[] = [
    fingerprintCheck,
    platformCheck,
    releaseGateCheck,
    activeRolloutCheck,
    signatureCheck,
    activeJobCheck,
    duplicateReleaseCheck,
  ];

  const eligible = checks.every((check) => check.status !== "blocked");

  let canDeploy = true;
  let deployBlockerReason: ReleasePreviewDeployBlockerReason | null = null;
  if (
    input.deployment.requireServiceAccount &&
    !isServiceAccountForTeam(
      { ownerTeamId: input.actorOwnerTeamId as TeamId | null },
      input.deployment.teamId,
    )
  ) {
    canDeploy = false;
    deployBlockerReason = "service_account_required";
  }

  const summaryReason = deriveSummaryReason(checks, targetStatus);

  const hint = derivePreviewHint({
    activePartialRollout: input.activePartialRollout,
    deployment: input.deployment,
    duplicateRelease: input.duplicateRelease,
    fingerprint: input.fingerprint,
    fingerprintCheck,
    fingerprintEngine: input.fingerprintEngine,
    nativeCompatibility,
    platform: input.platform,
    platformMismatch,
    recommendedTargetBinaryVersion,
    registeredRows,
    summaryReason,
    targetBinaryVersion: input.targetBinaryVersion,
  });

  return {
    binaryVersions,
    canDeploy,
    checks,
    deployBlockerReason,
    deployment: {
      appId: input.deployment.appId,
      appName: input.deployment.appName,
      id: input.deployment.id,
      name: input.deployment.name,
      platform: input.deployment.platform,
      teamId: input.deployment.teamId,
    },
    eligible,
    hint,
    matchingBinaryVersions,
    nativeCompatibility,
    recommendedTargetBinaryVersion,
    summaryReason,
    targetStatus,
    targets,
  };
}

function computeNativeCompatibility(input: {
  fingerprint: string | null;
  fingerprintEngine: string | null;
  latestContiguousMatches: string[];
  matchingBinaryVersions: string[];
  registeredRows: readonly ReleasePreviewBinaryVersionRow[];
  scope: ReleasePreviewScope;
  sortedRows: readonly ReleasePreviewBinaryVersionRow[];
  targetRow: ReleasePreviewBinaryVersionRow | null;
}): ReleasePreviewNativeCompatibility | null {
  if (input.fingerprint === null) {
    return null;
  }

  if (input.sortedRows.length === 0) {
    return {
      comparedCount: 0,
      latestContiguousMatches: [],
      matchingBinaryVersions: [],
      reason: "no_binary_versions",
      scope: input.scope,
      status: "unsure",
    };
  }

  if (input.scope === "target") {
    const row = input.targetRow;
    if (!row) {
      return {
        comparedCount: 0,
        latestContiguousMatches: input.latestContiguousMatches,
        matchingBinaryVersions: input.matchingBinaryVersions,
        reason: "target_unregistered",
        scope: "target",
        status: "unsure",
      };
    }
    if (row.fingerprint === null) {
      return {
        comparedCount: 0,
        latestContiguousMatches: input.latestContiguousMatches,
        matchingBinaryVersions: input.matchingBinaryVersions,
        reason: "unknown_fingerprint",
        scope: "target",
        status: "unsure",
      };
    }
    if (hasEngineMismatch(row.engine, input.fingerprintEngine)) {
      return {
        comparedCount: 1,
        latestContiguousMatches: input.latestContiguousMatches,
        matchingBinaryVersions: input.matchingBinaryVersions,
        reason: "engine_mismatch",
        scope: "target",
        status: "unsure",
      };
    }
    if (row.fingerprint === input.fingerprint) {
      return {
        comparedCount: 1,
        latestContiguousMatches: input.latestContiguousMatches,
        matchingBinaryVersions: input.matchingBinaryVersions,
        reason: "matched",
        scope: "target",
        status: "yes",
      };
    }
    return {
      comparedCount: 1,
      latestContiguousMatches: input.latestContiguousMatches,
      matchingBinaryVersions: input.matchingBinaryVersions,
      reason: "fingerprint_disagreement",
      scope: "target",
      status: "no",
    };
  }

  // `scope: "latest"` answers whether the checkout matches shipped store builds,
  // so inferred rows from prior OTA history cannot stand in for registered binaries.
  if (input.registeredRows.length === 0) {
    return {
      comparedCount: 0,
      latestContiguousMatches: [],
      matchingBinaryVersions: input.matchingBinaryVersions,
      reason: "no_registered_binary_versions",
      scope: "latest",
      status: "unsure",
    };
  }

  const newest = input.registeredRows[0]!;
  if (newest.fingerprint === null) {
    return {
      comparedCount: 0,
      latestContiguousMatches: [],
      matchingBinaryVersions: input.matchingBinaryVersions,
      reason: "unknown_fingerprint",
      scope: "latest",
      status: "unsure",
    };
  }
  if (hasEngineMismatch(newest.engine, input.fingerprintEngine)) {
    return {
      comparedCount: 1,
      latestContiguousMatches: [],
      matchingBinaryVersions: input.matchingBinaryVersions,
      reason: "engine_mismatch",
      scope: "latest",
      status: "unsure",
    };
  }
  if (input.latestContiguousMatches.length > 0) {
    return {
      comparedCount: input.latestContiguousMatches.length,
      latestContiguousMatches: input.latestContiguousMatches,
      matchingBinaryVersions: input.matchingBinaryVersions,
      reason: "matched",
      scope: "latest",
      status: "yes",
    };
  }
  return {
    comparedCount: 1,
    latestContiguousMatches: [],
    matchingBinaryVersions: input.matchingBinaryVersions,
    reason: "fingerprint_disagreement",
    scope: "latest",
    status: "no",
  };
}

function computeTargetStatus(input: {
  fingerprint: string | null;
  fingerprintEngine: string | null;
  targetBinaryVersion: string | null;
  targetRow: ReleasePreviewBinaryVersionRow | null;
}): ReleasePreviewTargetStatus | null {
  if (input.targetBinaryVersion === null) {
    return null;
  }

  const row = input.targetRow;
  if (!row) {
    return "unregistered";
  }

  if (input.fingerprint === null) {
    return row.source === "registered" ? "registered" : "inferred";
  }

  if (row.fingerprint === null) {
    return "unknown_fingerprint";
  }
  if (hasEngineMismatch(row.engine, input.fingerprintEngine)) {
    return "engine_mismatch";
  }
  if (row.fingerprint === input.fingerprint) {
    return "matched";
  }
  return "fingerprint_disagreement";
}

function computeRecommendedTargetBinaryVersion(input: {
  fingerprint: string | null;
  latestContiguousMatches: string[];
  matchingBinaryVersions: string[];
  scope: ReleasePreviewScope;
  targetBinaryVersion: string | null;
  targetStatus: ReleasePreviewTargetStatus | null;
}): string | null {
  if (input.scope === "latest") {
    return input.latestContiguousMatches[0] ?? null;
  }
  if (input.fingerprint === null) {
    return input.targetStatus === "registered" || input.targetStatus === "inferred"
      ? input.targetBinaryVersion
      : null;
  }
  if (input.targetStatus === "matched") {
    return input.targetBinaryVersion;
  }
  return (
    input.latestContiguousMatches[0] ??
    input.matchingBinaryVersions[0] ??
    null
  );
}

function buildFingerprintCheck(input: {
  blockOnFingerprintMismatch: boolean;
  fingerprint: string | null;
  fingerprintEngine: string | null;
  registeredRows: readonly ReleasePreviewBinaryVersionRow[];
  scope: ReleasePreviewScope;
  targetRow: ReleasePreviewBinaryVersionRow | null;
}): Extract<ReleasePreviewCheck, { code: "fingerprint" }> {
  if (input.fingerprint === null) {
    return {
      code: "fingerprint",
      reason: "no_fingerprint",
      status: "not_checked",
    };
  }

  const comparedRow =
    input.scope === "target"
      ? input.targetRow
      : input.registeredRows[0] ?? null;

  if (!comparedRow) {
    return {
      code: "fingerprint",
      reason: "unregistered",
      status: "ok",
    };
  }

  const storedFields = {
    binaryVersion: comparedRow.binaryVersion,
    storedEngine: comparedRow.engine,
    storedFingerprint: comparedRow.fingerprint,
    storedFingerprintSource: comparedRow.fingerprintSource,
    storedSource: comparedRow.source,
  };

  if (comparedRow.fingerprint === null) {
    return {
      code: "fingerprint",
      reason: "unknown_fingerprint",
      status: "ok",
      ...storedFields,
    };
  }

  const engineMismatch = hasEngineMismatch(
    comparedRow.engine,
    input.fingerprintEngine,
  );
  const differs = comparedRow.fingerprint !== input.fingerprint;

  if (engineMismatch) {
    return {
      code: "fingerprint",
      reason: "engine_mismatch",
      status:
        differs && input.blockOnFingerprintMismatch ? "blocked" : "warning",
      ...storedFields,
    };
  }

  if (differs) {
    return {
      code: "fingerprint",
      reason: "fingerprint_disagreement",
      status: input.blockOnFingerprintMismatch ? "blocked" : "warning",
      ...storedFields,
    };
  }

  return {
    code: "fingerprint",
    status: "ok",
    ...storedFields,
  };
}

/**
 * Canonical precedence order for release-preview eligibility blockers,
 * matching the exact refusal order of `POST /v1/deployments/:deploymentId/releases`:
 * release gate (`promotion_required`) -> `checkDeploymentAvailable`
 * (`platform_mismatch`, `active_rollout_exists`) -> `checkReleaseCreatePreconditions`
 * (`signature_required`) -> `createRelease` (`fingerprint_disagreement`, `duplicate_release`).
 *
 * Shared by `deriveSummaryReason` and `problemForReleasePreview` so preview
 * summaries and canonical HTTP problems cannot drift.
 */
export const RELEASE_PREVIEW_ELIGIBILITY_BLOCKER_ORDER = [
  "release_gate",
  "platform",
  "active_rollout",
  "signature",
  "fingerprint",
  "duplicate_release",
] as const;

export function findPrimaryEligibilityBlocker(
  checks: readonly ReleasePreviewCheck[],
): ReleasePreviewCheck | null {
  for (const code of RELEASE_PREVIEW_ELIGIBILITY_BLOCKER_ORDER) {
    const check = checks.find((entry) => entry.code === code);
    if (check?.status === "blocked") {
      return check;
    }
  }
  return null;
}

function deriveSummaryReason(
  checks: readonly ReleasePreviewCheck[],
  targetStatus: ReleasePreviewTargetStatus | null,
): ReleasePreviewSummaryReason {
  const primaryBlocker = findPrimaryEligibilityBlocker(checks);
  if (primaryBlocker !== null) {
    switch (primaryBlocker.code) {
      case "release_gate":
        return "promotion_required";
      case "platform":
        return "platform_mismatch";
      case "active_rollout":
        return "active_rollout";
      case "signature":
        return "signature_required";
      case "fingerprint":
        return primaryBlocker.reason === "engine_mismatch"
          ? "engine_mismatch"
          : "fingerprint_disagreement";
      case "duplicate_release":
        return "duplicate_release";
      case "active_job":
        break;
    }
  }
  if (targetStatus === "unregistered") {
    return "unregistered";
  }
  return "ok";
}

function derivePreviewHint(input: {
  activePartialRollout: {
    releaseLabel: string;
    rolloutPercentage: number;
  } | null;
  deployment: ReleasePreviewDeploymentInfo;
  duplicateRelease: { releaseLabel: string } | null;
  fingerprint: string | null;
  fingerprintCheck: Extract<ReleasePreviewCheck, { code: "fingerprint" }>;
  fingerprintEngine: string | null;
  nativeCompatibility: ReleasePreviewNativeCompatibility | null;
  platform: AppPlatform | null;
  platformMismatch: { appPlatform: AppPlatform; requestPlatform: AppPlatform } | null;
  recommendedTargetBinaryVersion: string | null;
  registeredRows: readonly ReleasePreviewBinaryVersionRow[];
  summaryReason: ReleasePreviewSummaryReason;
  targetBinaryVersion: string | null;
}): string | null {
  const targetLabel =
    input.targetBinaryVersion ??
    input.registeredRows[0]?.binaryVersion ??
    "the target binary";

  switch (input.summaryReason) {
    case "platform_mismatch":
      return input.platformMismatch
        ? `Deployment "${input.deployment.name}" belongs to an ${input.platformMismatch.appPlatform} app, not ${input.platformMismatch.requestPlatform}. Select the matching app or deployment.`
        : "The requested platform does not match this app's platform.";
    case "promotion_required":
      return `Deployment "${input.deployment.name}" requires promotion. Publish to another deployment first and promote it here.`;
    case "active_rollout":
      return input.activePartialRollout
        ? `Finish or disable the active partial rollout (${input.activePartialRollout.releaseLabel}, ${input.activePartialRollout.rolloutPercentage}%) before publishing a new release.`
        : "Finish or disable the active partial rollout before publishing a new release.";
    case "signature_required":
      return `App "${input.deployment.appName}" requires code signing. Pass --private-key-path <path> to sign the release.`;
    case "fingerprint_disagreement": {
      const platformFlag =
        input.platform ?? input.deployment.platform ?? "<ios|android>";
      return `Native code changed since ${targetLabel} was registered. Ship a store build, or run \`cmpatch fingerprint --platform ${platformFlag} --verbose\` to see what changed.`;
    }
    case "engine_mismatch":
      return `The stored fingerprint for ${targetLabel} was computed with a different fingerprint engine (${input.fingerprintCheck.storedEngine ?? "unknown"} vs ${input.fingerprintEngine ?? "unknown"}). Upgrade the CLI or re-register the store build to compare reliably.`;
    case "duplicate_release":
      return input.duplicateRelease
        ? `The bundle matches the latest published release (${input.duplicateRelease.releaseLabel}). Pass --no-duplicate-release-error to publish anyway.`
        : "The bundle matches the latest published release. Pass --no-duplicate-release-error to publish anyway.";
    case "unregistered":
      if (input.fingerprint === null) {
        return `Binary version ${targetLabel} is not registered yet. Publishing will create its first release entry.`;
      }
      return input.recommendedTargetBinaryVersion !== null
        ? `Binary version ${targetLabel} is not registered yet (the first release will infer its fingerprint). Matching registered version: ${input.recommendedTargetBinaryVersion}.`
        : `Binary version ${targetLabel} is not registered yet. The first release will infer its fingerprint.`;
    case "ok":
      if (input.nativeCompatibility?.reason === "no_registered_binary_versions") {
        return "No store builds are registered for this deployment yet (only inferred versions from past OTA releases exist). Register a store build with `cmpatch binary register --artifact <path>`, or pass `--target-binary-version <version>` to check a specific version.";
      }
      return null;
  }
}
