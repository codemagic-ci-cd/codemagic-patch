// Adapted from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/checkForUpdate.ts (Apache-2.0). Changes from upstream, documented in
// specs/UPSTREAM-DIVERGENCE.md:
// 1. `NativeCodemagicPatch` -> `CodemagicPatch` (../nativeCodemagicPatch), with the
//    object-wrapped return shapes this package's native boundary uses (see
//    specs/ARCHITECTURE.md § 4): `verifyJwtSignature()` returns `{ valid }`, not a bare
//    boolean.
// 2. `fetchManifest()`'s result is a real discriminated union at this package's native
//    boundary (`ManifestFetchResult` in ../definitions), not upstream's flat
//    status/source struct — a consequence of ADR-0001's divergence (Capacitor's bridge
//    has no RN-codegen constraint against unions). This removes upstream's
//    `result.source as "running-package" | "binary-version"` cast: the union already
//    narrows correctly once `result.status === "ok"` is checked.
// 3. `CodemagicPatchError`/`CodemagicPatchErrorCode` now come from ../definitions, not
//    ./types — see specs/adr/0008-unified-error-taxonomy.md.
// 4. A rejected `fetchManifest()` records `Failed(status=check, reason=network)`,
//    once per distinct deployment key and failure code per process
//    (`state.lastCheckFailureCode`, `state.lastCheckFailureDeploymentKey`).
//    client/specs/metrics/Spec.md's `network` reason covers manifest fetches, but
//    upstream's own checkForUpdate.ts records nothing there — see
//    specs/CHANGELOG.md#e4--network-failure-reason-metrics.
//
// The release-age rule (`context.buildTime`, the two `isOlderThanBinary` checks in
// `evaluateManifest`, `releasedAt` on the remote package) is ported from the same file
// at the internal monorepo's commit a91334717c3e925095746946c6ce768bf36bb34a (CMP-176), with
// one omission:
// 5. Upstream's `logReleaseOlderThanBinary()` (a `console.debug` naming the skipped
//    release, gated on React Native's `__DEV__`) is left out, for the reason sync.ts
//    leaves out its `__DEV__` warning: Capacitor has no such build flag.
//
// The per-call deployment key (the `deploymentKey` argument and its validation, the
// check's key on every event and on the remote package, the key-change warning, the
// restamp and the stale-pending discard on an up-to-date check) is implemented here
// independently of the React Native SDK's same change, with the same names.

import {
  CodemagicPatchError,
  CodemagicPatchErrorCode,
  type ManifestContext,
  type ManifestSource,
} from '../definitions';
import CodemagicPatch from '../nativeCodemagicPatch';

import { emitActiveIfDue, recordEvent } from './events';
import { commonFailurePayload, networkFailurePayload, readDataString } from './failurePayload';
import { isBinaryRevert, isNoOp, isOlderThanBinary, parseReleasedAt, selectTarget } from './manifest';
import { parseManifestJson, parseStoreUpdateMetadata, type StoreUpdateMetadata } from './parser';
import { computeRolloutHash } from './rollout';
import { clearSuspendActivationTimer, ensureHydrated, queueRunningPackageReport, state } from './runtime';
import type { ManifestResponse, RemotePackage, RuntimeRemotePackage, UpdateCheckResult } from './types';

// The last instant a Date can express; a build time is never later.
const MAX_DATE_MS = 8_640_000_000_000_000;

// The key becomes one URL path segment: unreserved characters only, never a dot segment.
const DEPLOYMENT_KEY_PATTERN = /^[A-Za-z0-9_.~-]+$/;

/**
 * The per-call deployment key, or `undefined` when none was given. Any other
 * value that is not a usable key is an error, never a fallback to the configured key.
 */
export function parseDeploymentKeyOption(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !DEPLOYMENT_KEY_PATTERN.test(value) || value === '.' || value.includes('..')) {
    throw new CodemagicPatchError(
      CodemagicPatchErrorCode.InvalidArgument,
      'deploymentKey is not a valid deployment key. A key contains only ASCII letters, digits, "-", "_", ".", and "~". Copy it from the Patch dashboard or CLI, or omit deploymentKey to use the default.',
    );
  }
  return value;
}

function warnOnDeploymentKeyChange(deploymentKey: string): void {
  const previous = state.lastCheckDeploymentKey;
  state.lastCheckDeploymentKey = deploymentKey;
  if (previous === null || previous === deploymentKey || state.deploymentKeySwitchWarned) {
    return;
  }
  state.deploymentKeySwitchWarned = true;
  console.warn(
    '[codemagic-patch] This update check uses a different deployment key from the previous check, ' +
      'which switches the device between deployments. Pass the same deploymentKey on every call.',
  );
}

/** Drops a pending package that a check up to date at the running package no longer offers. */
async function discardStalePendingPackage(runningPackageHash: string): Promise<void> {
  const pending = state.pendingPackage;
  if (!pending || pending.packageHash === runningPackageHash) {
    return;
  }
  try {
    await CodemagicPatch.discardPendingUpdate({ packageHash: pending.packageHash });
  } catch {
    // Disk still names the package as pending, so memory keeps it too.
    return;
  }
  // An install that finished meanwhile is not the package that was discarded.
  if (state.pendingPackage === pending) {
    state.pendingPackage = null;
    state.pendingInstallMode = null;
    state.pendingMinimumBackgroundDuration = 0;
    clearSuspendActivationTimer();
    state.blockedActivation = false;
  }
}

/**
 * Moves the confirmed running package's metrics to the deployment that just served its
 * hash: its stored key becomes `deploymentKey` and `Active` is due again. `Applied` is
 * never resent, so a package still awaiting confirmation is left alone.
 */
async function restampRunningPackage(deploymentKey: string): Promise<void> {
  const running = state.runningPackage;
  if (!running || state.pendingPackage || state.pendingEmbeddedRevert || running.deploymentKey === deploymentKey) {
    return;
  }
  try {
    await CodemagicPatch.setPackageDeploymentKey({ packageHash: running.packageHash, deploymentKey });
  } catch {
    return;
  }
  for (const runtimePackage of new Set([running, state.confirmedPackage])) {
    if (runtimePackage?.packageHash === running.packageHash) {
      runtimePackage.deploymentKey = deploymentKey;
      runtimePackage.lastActiveReportedAt = null;
    }
  }
  await emitActiveIfDue(running);
}

/** The manifest names the running package's hash: nothing to install under `deploymentKey`. */
function settleUpToDateAtRunningPackage(deploymentKey: string): Promise<void> {
  return queueRunningPackageReport(() => reconcile(deploymentKey));
}

async function reconcile(deploymentKey: string): Promise<void> {
  const running = state.runningPackage;
  if (!running) {
    return;
  }
  await discardStalePendingPackage(running.packageHash);
  await restampRunningPackage(deploymentKey);
}

function createRemotePackageView(remotePackage: RuntimeRemotePackage, previouslyFailed: boolean): RemotePackage {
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
    action: 'up-to-date',
    ...updateCheckBase(),
  });
}

function otaUpdateResult(remotePackage: RuntimeRemotePackage): UpdateCheckResult {
  return rememberUpdateCheckResult({
    action: 'ota-update',
    remotePackage: createRemotePackageView(
      remotePackage,
      state.failedInstall?.packageHash === remotePackage.packageHash,
    ),
    ...updateCheckBase(),
  });
}

function embeddedRevertResult(): UpdateCheckResult {
  return rememberUpdateCheckResult({
    action: 'embedded-revert',
    ...updateCheckBase(),
  });
}

function applyNativeManifestContext(context: ManifestContext): void {
  // Native may report `null` when it cannot determine the binary version for
  // the current process — propagate as-is so downstream consumers can decide
  // how to handle the absence rather than receiving a fabricated value.
  state.binaryVersion = context.binaryVersion;
  const { buildTime } = context;
  state.buildTime =
    typeof buildTime === 'number' && Number.isInteger(buildTime) && buildTime > 0 && buildTime <= MAX_DATE_MS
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
 * Verify code signing per the 4-way enforcement matrix:
 * - key ✓ + sig ✓ → verify (CodemagicPatch.verifyJwtSignature)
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
    await recordEvent('Failed', {
      packageHash,
      deploymentKey,
      status: 'check',
      reason: 'signature_verification',
    });
    return 'Manifest signature verification failed (missing signature)';
  }

  const { valid } = await CodemagicPatch.verifyJwtSignature({
    jwt: signature,
    contentHash: packageHash,
  });

  if (valid) {
    return null;
  }

  await recordEvent('Failed', {
    packageHash,
    deploymentKey,
    status: 'check',
    reason: 'signature_verification',
  });
  return 'Manifest signature verification failed (public key mismatch)';
}

/**
 * The hash the no-op tests compare with: the running package, or the embedded bundle
 * when nothing is running or pending (a pending package must stay replaceable).
 */
function currentBundleHash(embeddedPackageHash: string | null): string {
  if (state.runningPackage) {
    return state.runningPackage.packageHash;
  }
  return state.pendingPackage ? '' : (embeddedPackageHash ?? '');
}

async function evaluateManifest(
  manifest: ManifestResponse | null,
  source: ManifestSource,
  embeddedPackageHash: string | null,
  deploymentKey: string,
): Promise<UpdateCheckResult> {
  if (!manifest) {
    throw new CodemagicPatchError(CodemagicPatchErrorCode.InvalidManifest, 'Manifest schema validation failed');
  }

  if (isBinaryRevert(manifest)) {
    return state.runningPackage ? embeddedRevertResult() : upToDateResult();
  }

  // A root older than the binary is handled like a null target, whatever the
  // rollout and the running package: the root is the newest release, so every
  // release for this binary version is older than the embedded bundle.
  if (isOlderThanBinary(parseReleasedAt(manifest.released_at), state.buildTime)) {
    return state.runningPackage ? embeddedRevertResult() : upToDateResult();
  }

  const runningHash = currentBundleHash(embeddedPackageHash);

  if (isNoOp(manifest, runningHash)) {
    await settleUpToDateAtRunningPackage(deploymentKey);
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
    return state.runningPackage ? embeddedRevertResult() : upToDateResult();
  }

  if (target.isPreviousFallback && target.packageHash === runningHash) {
    await settleUpToDateAtRunningPackage(deploymentKey);
    return upToDateResult();
  }

  // The selected target is already installed and awaiting restart — nothing to
  // download or install, so skip before signature enforcement (a path that
  // installs nothing is not signature-verified, same as the no-op path).
  if (state.pendingPackage?.packageHash === target.packageHash) {
    return upToDateResult();
  }

  const signatureError = await getManifestSignatureError(target.signature, target.packageHash, deploymentKey);

  if (signatureError) {
    if (target.isPreviousFallback) {
      return upToDateResult();
    }

    state.failedInstall = {
      packageHash: target.packageHash,
      reason: 'signature_verification',
    };
    throw new CodemagicPatchError(CodemagicPatchErrorCode.SignatureMismatch, signatureError);
  }

  const runtimeRemote: RuntimeRemotePackage = {
    packageHash: target.packageHash,
    label: target.releaseLabel,
    deploymentKey,
    releaseNotes: target.releaseNotes ?? null,
    isMandatory: target.isMandatory,
    fullBundleUrl: target.fullBundleUrl,
    // PROTOCOL.md: responses on the fallback path MUST omit patch_url, and any
    // patch_url present there is a protocol violation the client must ignore.
    // Enforced here rather than trusted from the manifest, regardless of what a
    // (possibly buggy) server actually sent — see specs/PROTOCOL-CONFORMANCE.md J5.
    patchUrl: source === 'binary-version' ? null : (target.patchUrl ?? null),
    fullBundleSize: target.fullBundleSize,
    patchSize: source === 'binary-version' ? null : (target.patchSize ?? null),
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
  const requestedDeploymentKey = parseDeploymentKeyOption(deploymentKey);
  await ensureHydrated();

  try {
    const result = await CodemagicPatch.fetchManifest(
      requestedDeploymentKey === undefined ? {} : { deploymentKey: requestedDeploymentKey },
    );
    // A successful fetch ends any run of identical check-failure events this
    // process was suppressing (see the catch block below) — the next failure,
    // whenever it comes, is a fresh outage, not a continuation of the last one.
    state.lastCheckFailureCode = null;
    state.lastCheckFailureDeploymentKey = null;
    applyNativeManifestContext(result.context);
    applyStoreUpdateMetadata(parseStoreUpdateMetadata(result.metaJson, result.context.binaryVersion));
    const checkDeploymentKey = result.context.deploymentKey;
    warnOnDeploymentKeyChange(checkDeploymentKey);

    if (state.binaryVersion === null) {
      // Native did not report a binary version for this process. Without a
      // baseline we cannot evaluate manifest targets or compare against
      // `meta.json`, so the round becomes a no-op. Surface the condition
      // through a Failed metric event so the gap is visible in telemetry.
      await recordEvent('Failed', {
        deploymentKey: checkDeploymentKey,
        status: 'check',
        reason: 'missing_binary_version',
        payload: commonFailurePayload(),
      });
      return upToDateResult();
    }

    if (result.status === 'not-found') {
      return upToDateResult();
    }

    // `result` is narrowed to the "ok" branch of ManifestFetchResult here, so
    // `result.source` is already `ManifestSource` — no upstream-style cast needed.
    const embeddedPackageHash =
      typeof result.context.embeddedPackageHash === 'string' ? result.context.embeddedPackageHash : null;
    return await evaluateManifest(
      parseManifestJson(result.manifestJson),
      result.source,
      embeddedPackageHash,
      checkDeploymentKey,
    );
  } catch (error) {
    if (error instanceof CodemagicPatchError) {
      throw error;
    }

    // A rejected CodemagicPatch.fetchManifest() call — anything else thrown in
    // this block already surfaced as its own CodemagicPatchError above and is
    // handled by its own reason (missing_binary_version, signature_verification,
    // invalid_manifest), not this one. client/specs/metrics/Spec.md's `network`
    // reason is explicitly "Manifest fetch or artifact download failed", so a
    // manifest-fetch failure gets the same reason downloadUpdate.ts already
    // records for a download failure — read from the native rejection itself,
    // before it's wrapped below, since that's where detail_code/detail_message
    // (PROTOCOL.md § Metric Event `Failed` Payload) actually live.
    // state.binaryVersion has no source until a manifest fetch actually resolves
    // once (see applyNativeManifestContext below) — for a device where this is
    // the first check of the process, or one stuck in a sustained outage, that
    // may never have happened yet. Native attaches the key it resolved for this
    // fetch and its binaryVersion onto the rejection for exactly this reason,
    // under the same `data` channel as detail_code/detail_message; a blank key
    // would make the server's required-field validation drop the event.
    const failedDeploymentKey = readDataString(error, 'deployment_key') ?? requestedDeploymentKey ?? '';
    const binaryVersion = readDataString(error, 'binary_version');
    const payload = networkFailurePayload(error);
    // `networkFailurePayload` always sets `code` in practice (`MetricsFailurePayload.code`
    // is optional only because other failure reasons have no code at all) — normalized
    // to `null` here purely to match `lastCheckFailureCode`'s type, not because it's
    // ever actually missing for a `network` payload.
    const failureCode = payload.code ?? null;

    // Code-review finding: a sustained outage (artifact origin and metrics API
    // both unreachable, or the device simply offline) re-enters this catch
    // block on every foreground sync, each with its own unique event_id
    // (events.ts never collapses these), so an extended outage could fill the
    // WAL's 100-event cap with near-identical reports of the same failure —
    // oldest-first eviction (enforceEventQueueCap) would then push out genuinely
    // distinct earlier events (Downloaded/Installed) first. Only the first
    // occurrence of a given failure code under a given key is recorded; a change
    // in code (a different failure mode), in key (another deployment), or a
    // successful check in between (which resets both above) starts recording again.
    if (state.lastCheckFailureCode !== failureCode || state.lastCheckFailureDeploymentKey !== failedDeploymentKey) {
      state.lastCheckFailureCode = failureCode;
      state.lastCheckFailureDeploymentKey = failedDeploymentKey;
      await recordEvent('Failed', {
        status: 'check',
        reason: 'network',
        payload,
        deploymentKey: failedDeploymentKey,
        ...(binaryVersion ? { binaryVersion } : {}),
      });
    }

    throw new CodemagicPatchError(
      CodemagicPatchErrorCode.NetworkError,
      error instanceof Error ? error.message : 'Network error during update check',
    );
  }
}
