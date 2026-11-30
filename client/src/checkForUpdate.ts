import {
  CodemagicPatchError,
  CodemagicPatchErrorCode,
  type ManifestResponse,
  type RemotePackage,
  type RuntimeRemotePackage,
  type UpdateCheckResult,
} from "./types";
import NativeCodemagicPatch, {
  type NativeManifestContext,
  type NativeManifestSource,
} from "./NativeCodemagicPatch";
import {
  isBinaryRevert,
  isNoOp,
  isOlderThanBinary,
  parseReleasedAt,
  selectTarget,
} from "./manifest";
import {
  parseManifestJson,
  parseStoreUpdateMetadata,
  type StoreUpdateMetadata,
} from "./parser";
import { computeRolloutHash } from "./rollout";
import { ensureHydrated, state } from "./runtime";
import { recordEvent } from "./events";
import { commonFailurePayload } from "./failurePayload";
import { assertDeploymentKeyOption, noteCheckDeploymentKey } from "./deploymentKey";
import { reconcileRunningPackage } from "./reconcileRunningPackage";

// The last instant a Date can express; a build time is never later.
const MAX_DATE_MS = 8_640_000_000_000_000;

function createRemotePackageView(
  remotePackage: RuntimeRemotePackage,
  previouslyFailed: boolean,
): RemotePackage {
  return {
    packageHash: remotePackage.packageHash,
    label: remotePackage.label,
    deploymentKey: remotePackage.deploymentKey,
    releaseNotes: remotePackage.releaseNotes,
    isMandatory: remotePackage.isMandatory,
    fullBundleUrl: remotePackage.fullBundleUrl,
    patchUrl: remotePackage.patchUrl,
    fullBundleSize: remotePackage.fullBundleSize ?? 0,
    patchSize: remotePackage.patchSize ?? null,
    previouslyFailed,
  };
}

function updateCheckBase() {
  return {
    isStoreUpdateAvailable: state.storeUpdateAvailable,
    latestBinaryVersion: state.latestBinaryVersion,
  };
}

function rememberUpdateCheckResult(result: UpdateCheckResult): UpdateCheckResult {
  state.lastUpdateCheckResult = result;
  return result;
}

function upToDateResult(): UpdateCheckResult {
  return rememberUpdateCheckResult({
    action: "up-to-date",
    ...updateCheckBase(),
  });
}

function otaUpdateResult(remotePackage: RuntimeRemotePackage): UpdateCheckResult {
  return rememberUpdateCheckResult({
    action: "ota-update",
    remotePackage: createRemotePackageView(
      remotePackage,
      state.failedInstall?.packageHash === remotePackage.packageHash,
    ),
    ...updateCheckBase(),
  });
}

function embeddedRevertResult(): UpdateCheckResult {
  return rememberUpdateCheckResult({
    action: "embedded-revert",
    ...updateCheckBase(),
  });
}

function applyNativeManifestContext(context: NativeManifestContext): void {
  // Native may report `null` when it cannot determine the binary version for
  // the current process — propagate as-is so downstream consumers can decide
  // how to handle the absence rather than receiving a fabricated value.
  state.binaryVersion = context.binaryVersion;
  const { buildTime } = context;
  state.buildTime =
    typeof buildTime === "number" &&
    Number.isInteger(buildTime) &&
    buildTime > 0 &&
    buildTime <= MAX_DATE_MS
      ? buildTime
      : null;
  // Never let an empty native deviceId clobber the hydrated id.
  if (context.deviceId) {
    state.deviceId = context.deviceId;
  }
  state.publicKeyConfigured = context.publicKeyConfigured;
}

function applyStoreUpdateMetadata(metadata: StoreUpdateMetadata): void {
  state.latestBinaryVersion = metadata.latestBinaryVersion;
  state.storeUpdateAvailable = metadata.isStoreUpdateAvailable;
}

/**
 * Verify code signing per Spec §Enforcement Rules (4-way matrix):
 * - key ✓ + sig ✓ → verify (NativeCodemagicPatch.verifyJwtSignature)
 * - key ✓ + sig ✗ → reject (missing signature)
 * - key ✗ + sig ✓ → skip (warning only)
 * - key ✗ + sig ✗ → proceed normally
 */
async function getManifestSignatureError(
  signature: string | null | undefined,
  packageHash: string,
  deploymentKey: string,
): Promise<string | null> {
  if (!state.publicKeyConfigured) {
    return null;
  }

  if (!signature) {
    await recordEvent("Failed", {
      packageHash,
      deploymentKey,
      status: "check",
      reason: "signature_verification",
    });
    return "Manifest signature verification failed (missing signature)";
  }

  const valid = await NativeCodemagicPatch.verifyJwtSignature({
    jwt: signature,
    contentHash: packageHash,
  });

  if (valid) {
    return null;
  }

  await recordEvent("Failed", {
    packageHash,
    deploymentKey,
    status: "check",
    reason: "signature_verification",
  });
  return "Manifest signature verification failed (public key mismatch)";
}

// A skipped release is "not taken, not a failure": no metric event, only a
// development log line.
function logReleaseOlderThanBinary(label: string | undefined, releasedAt: number | null): void {
  if (typeof __DEV__ !== "undefined" && __DEV__ && releasedAt !== null && state.buildTime !== null) {
    console.debug(
      `[codemagic-patch] skipped release ${label ?? "(unlabeled)"}: released ${new Date(releasedAt).toISOString()}, before this build (${new Date(state.buildTime).toISOString()}); the embedded bundle is newer`,
    );
  }
}

async function evaluateManifest(
  manifest: ManifestResponse | null,
  source: NativeManifestSource,
  context: NativeManifestContext,
): Promise<UpdateCheckResult> {
  const { deploymentKey } = context;

  if (!manifest) {
    throw new CodemagicPatchError(
      CodemagicPatchErrorCode.INVALID_MANIFEST,
      "Manifest schema validation failed",
    );
  }

  if (isBinaryRevert(manifest)) {
    return state.runningPackage ? embeddedRevertResult() : upToDateResult();
  }

  // A root older than the binary is handled like a null target, whatever the
  // rollout and the running package: the root is the newest release, so every
  // release for this binary version is older than the embedded bundle.
  const rootReleasedAt = parseReleasedAt(manifest.released_at);
  if (isOlderThanBinary(rootReleasedAt, state.buildTime)) {
    logReleaseOlderThanBinary(manifest.release_label, rootReleasedAt);
    return state.runningPackage ? embeddedRevertResult() : upToDateResult();
  }

  // On the embedded bundle the device already runs the embedded hash's bytes,
  // unless a pending package would replace them at the next restart.
  const runningHash =
    state.runningPackage?.packageHash ??
    (state.pendingPackage ? "" : context.embeddedPackageHash ?? "");

  if (isNoOp(manifest, runningHash)) {
    await reconcileRunningPackage(deploymentKey);
    return upToDateResult();
  }

  const rolloutEligible =
    !manifest.release_label ||
    manifest.rollout_percentage === undefined ||
    manifest.rollout_percentage === null ||
    manifest.rollout_percentage >= 100 ||
    computeRolloutHash(state.deviceId, manifest.release_label) < manifest.rollout_percentage;

  const target = selectTarget(manifest, rolloutEligible);

  if (!target) {
    return upToDateResult();
  }

  // Only the rollout fallback reaches this: the root is not older, but the
  // previous release this device would take is.
  if (isOlderThanBinary(target.releasedAt, state.buildTime)) {
    logReleaseOlderThanBinary(target.releaseLabel, target.releasedAt);
    return state.runningPackage ? embeddedRevertResult() : upToDateResult();
  }

  if (target.isPreviousFallback && target.packageHash === runningHash) {
    await reconcileRunningPackage(deploymentKey);
    return upToDateResult();
  }

  // The selected target is already installed and awaiting restart — nothing to
  // download or install, so skip before signature enforcement (a path that
  // installs nothing is not signature-verified, same as the no-op path).
  if (state.pendingPackage?.packageHash === target.packageHash) {
    return upToDateResult();
  }

  const signatureError = await getManifestSignatureError(
    target.signature,
    target.packageHash,
    deploymentKey,
  );

  if (signatureError) {
    if (target.isPreviousFallback) {
      return upToDateResult();
    }

    state.failedInstall = {
      packageHash: target.packageHash,
      reason: "signature_verification",
    };
    throw new CodemagicPatchError(
      CodemagicPatchErrorCode.SIGNATURE_MISMATCH,
      signatureError,
    );
  }

  const runtimeRemote: RuntimeRemotePackage = {
    packageHash: target.packageHash,
    label: target.releaseLabel,
    deploymentKey,
    releaseNotes: target.releaseNotes ?? null,
    isMandatory: target.isMandatory,
    fullBundleUrl: target.fullBundleUrl,
    patchUrl: source === "binary-version" ? null : target.patchUrl ?? null,
    fullBundleSize: target.fullBundleSize,
    patchSize: source === "binary-version" ? null : target.patchSize ?? null,
    signature: target.signature ?? null,
    releasedAt: target.releasedAt,
  };

  state.remotePackage = runtimeRemote;
  return otaUpdateResult(runtimeRemote);
}

/**
 * Checks the server for an update without downloading it.
 *
 * @param deploymentKey Optional deployment key for this check. Not stored between calls.
 *   Omit to use the configured default key. An invalid value throws `INVALID_ARGUMENT`
 *   instead of falling back to the default key. An unknown key returns `{ action: "up-to-date" }`.
 */
export async function checkForUpdate(deploymentKey?: string): Promise<UpdateCheckResult> {
  assertDeploymentKeyOption(deploymentKey);
  await ensureHydrated();

  try {
    const result = await NativeCodemagicPatch.fetchManifest(
      deploymentKey === undefined ? {} : { deploymentKey },
    );
    noteCheckDeploymentKey(result.context.deploymentKey);
    applyNativeManifestContext(result.context);
    applyStoreUpdateMetadata(
      parseStoreUpdateMetadata(result.metaJson, result.context.binaryVersion),
    );

    if (state.binaryVersion === null) {
      // Native did not report a binary version for this process. Without a
      // baseline we cannot evaluate manifest targets or compare against
      // `meta.json`, so the round becomes a no-op. Surface the condition
      // through a Failed metric event so the gap is visible in telemetry.
      await recordEvent("Failed", {
        deploymentKey: result.context.deploymentKey,
        status: "check",
        reason: "missing_binary_version",
        payload: commonFailurePayload(),
      });
      return upToDateResult();
    }

    if (result.status === "not-found") {
      return upToDateResult();
    }

    // Native upholds the `NativeManifestSource` value space; the boundary type
    // is `string` for RN 0.76 codegen compatibility.
    return await evaluateManifest(
      parseManifestJson(result.manifestJson),
      result.source as NativeManifestSource,
      result.context,
    );
  } catch (error) {
    if (error instanceof CodemagicPatchError) {
      throw error;
    }

    throw new CodemagicPatchError(
      CodemagicPatchErrorCode.NETWORK_ERROR,
      error instanceof Error ? error.message : "Network error during update check",
    );
  }
}
