// Adapted from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/installUpdate.ts (Apache-2.0). Changes from upstream, documented in
// specs/UPSTREAM-DIVERGENCE.md:
// 1. `NativeCodemagicPatch` -> `CodemagicPatch` (../nativeCodemagicPatch).
// 2. `CodemagicPatchError`/`CodemagicPatchErrorCode` now come from ../definitions — see
//    specs/adr/0008-unified-error-taxonomy.md.
//
// The full-bundle retry taking its metadata from `nativeUpdateMetadata()` follows the
// same file at the internal monorepo's commit a91334717c3e925095746946c6ce768bf36bb34a (CMP-176).
// The retry's `deploymentKey`, the downloaded package's key checked against the handle's,
// the key on the native install request, a superseded install rejected as not downloaded,
// and the package's key on every event follow the per-call deployment key (see
// ./downloadUpdate.ts).

import { CodemagicPatchError, CodemagicPatchErrorCode } from '../definitions';
import CodemagicPatch from '../nativeCodemagicPatch';

import {
  forgetDownloadedPackage,
  nativeDownloadRequest,
  nativeUpdateMetadata,
  positiveByteCount,
} from './downloadUpdate';
import { createMetricEvent, enqueueMetricEvent, recordEvent } from './events';
import { commonFailurePayload, networkFailurePayload } from './failurePayload';
import {
  activatePendingPackageOrReload,
  clearSuspendActivationTimer,
  ensureHydrated,
  isCurrentlyBackgrounded,
  scheduleSuspendActivationIfDue,
  state,
} from './runtime';
import {
  type EmbeddedRevertUpdate,
  InstallMode,
  type InstallOptions,
  type InstallTarget,
  type LocalPackage,
  type MetricsEvent,
  type RuntimePackage,
  type RuntimeRemotePackage,
} from './types';

export const DEFAULT_INSTALL_MODE: InstallMode = InstallMode.ON_NEXT_RESTART;

function isEmbeddedRevertUpdate(target: InstallTarget): target is EmbeddedRevertUpdate {
  return 'action' in target && target.action === 'embedded-revert';
}

function createRuntimePackage(localPackage: LocalPackage, remotePackage: RuntimeRemotePackage): RuntimePackage {
  return {
    ...localPackage,
    binaryVersion: state.binaryVersion,
    signatureVerified: state.publicKeyConfigured ? Boolean(remotePackage.signature) : false,
    successReportedAt: null,
    lastActiveReportedAt: null,
  };
}

function createReadyMetricEvent(localPackage: LocalPackage, installMode: InstallMode): MetricsEvent {
  return createMetricEvent('Ready', {
    packageHash: localPackage.packageHash,
    deploymentKey: localPackage.deploymentKey,
    deliveryType: localPackage.source,
    status: installMode,
  });
}

async function enqueueReadyMetricEvent(localPackage: LocalPackage, installMode: InstallMode): Promise<MetricsEvent> {
  const readyEvent = createReadyMetricEvent(localPackage, installMode);
  await enqueueMetricEvent(readyEvent);
  return readyEvent;
}

/**
 * Native found the download record under another key, or a newer download took the
 * hash's slot while this install ran.
 */
function isSupersededInstall(error: unknown, remotePackage: RuntimeRemotePackage): boolean {
  return (
    (error as { code?: unknown } | null)?.code === CodemagicPatchErrorCode.NotDownloaded ||
    state.downloadedPackages.get(remotePackage.packageHash) !== remotePackage
  );
}

function supersededInstallError(remotePackage: RuntimeRemotePackage): CodemagicPatchError {
  forgetDownloadedPackage(remotePackage);
  return new CodemagicPatchError(
    CodemagicPatchErrorCode.NotDownloaded,
    'installUpdate failed because a later download replaced this package. Call downloadUpdate() again before calling installUpdate().',
  );
}

async function installNativeDownloadedPackage(
  localPackage: LocalPackage,
  remotePackage: RuntimeRemotePackage,
): Promise<LocalPackage> {
  const { deploymentKey } = remotePackage;
  try {
    await CodemagicPatch.installUpdate({ packageHash: localPackage.packageHash, deploymentKey });
  } catch (error) {
    if (isSupersededInstall(error, remotePackage)) {
      throw supersededInstallError(remotePackage);
    }
    if (localPackage.source !== 'patch' || !remotePackage.fullBundleUrl) {
      await recordEvent('Failed', {
        packageHash: localPackage.packageHash,
        deploymentKey,
        deliveryType: localPackage.source,
        status: 'install',
        reason: 'integrity',
        payload: commonFailurePayload(),
      });
      throw error;
    }

    try {
      await CodemagicPatch.downloadUpdate(
        nativeDownloadRequest(
          {
            packageHash: localPackage.packageHash,
            artifactType: 'full_bundle',
            url: remotePackage.fullBundleUrl,
            deploymentKey,
            metadata: nativeUpdateMetadata(remotePackage),
          },
          positiveByteCount(remotePackage.fullBundleSize),
        ),
      );
    } catch (downloadError) {
      forgetDownloadedPackage(remotePackage);
      await recordEvent('Failed', {
        packageHash: localPackage.packageHash,
        deploymentKey,
        deliveryType: 'full_bundle',
        status: 'download',
        reason: 'network',
        payload: networkFailurePayload(downloadError),
      });
      throw downloadError;
    }

    await recordEvent('Downloaded', {
      packageHash: localPackage.packageHash,
      deploymentKey,
      deliveryType: 'full_bundle',
    });
    const fallbackPackage: LocalPackage = {
      ...localPackage,
      source: 'full_bundle',
    };
    try {
      await CodemagicPatch.installUpdate({ packageHash: fallbackPackage.packageHash, deploymentKey });
    } catch (installError) {
      if (isSupersededInstall(installError, remotePackage)) {
        throw supersededInstallError(remotePackage);
      }
      await recordEvent('Failed', {
        packageHash: localPackage.packageHash,
        deploymentKey,
        deliveryType: 'full_bundle',
        status: 'install',
        reason: 'integrity',
        payload: commonFailurePayload(),
      });
      throw installError;
    }

    return fallbackPackage;
  }

  return localPackage;
}

export async function installUpdate(localPackage: InstallTarget, options?: InstallOptions): Promise<void> {
  await ensureHydrated();

  if (isEmbeddedRevertUpdate(localPackage)) {
    if (state.lastUpdateCheckResult !== localPackage) {
      throw new CodemagicPatchError(
        CodemagicPatchErrorCode.InvalidUpdateTarget,
        'installUpdate requires the current embedded-revert update target.',
      );
    }

    await CodemagicPatch.stageEmbeddedRevert();

    state.confirmedPackage = null;
    state.pendingPackage = null;
    state.pendingEmbeddedRevert = true;
    state.pendingInstallMode = options?.installMode ?? DEFAULT_INSTALL_MODE;
    state.previousPackage = null;
    state.pendingMinimumBackgroundDuration = options?.minimumBackgroundDuration ?? 0;
    clearSuspendActivationTimer();
    state.blockedActivation = false;

    await activateInstalledUpdate();

    return;
  }

  const downloadedRemotePackage = state.downloadedPackages.get(localPackage.packageHash);

  if (!downloadedRemotePackage) {
    throw new CodemagicPatchError(
      CodemagicPatchErrorCode.NotDownloaded,
      'installUpdate failed because this package has no completed download. Call downloadUpdate() before calling installUpdate().',
    );
  }

  if (downloadedRemotePackage.deploymentKey !== localPackage.deploymentKey) {
    throw new CodemagicPatchError(
      CodemagicPatchErrorCode.NotDownloaded,
      'installUpdate failed because a later download replaced this package under another deploymentKey. Call downloadUpdate() again before calling installUpdate().',
    );
  }

  const installMode = options?.installMode ?? DEFAULT_INSTALL_MODE;
  const installedLocalPackage = await installNativeDownloadedPackage(localPackage, downloadedRemotePackage);

  const runtimePackage = createRuntimePackage(installedLocalPackage, downloadedRemotePackage);

  state.pendingEmbeddedRevert = false;
  state.pendingPackage = runtimePackage;
  state.pendingInstallMode = installMode;
  state.pendingMinimumBackgroundDuration = options?.minimumBackgroundDuration ?? 0;
  clearSuspendActivationTimer();
  state.blockedActivation = false;
  state.failedInstall = null;

  state.events.push(await enqueueReadyMetricEvent(installedLocalPackage, installMode));

  await activateInstalledUpdate();
}

async function activateInstalledUpdate(): Promise<void> {
  if (state.pendingInstallMode === InstallMode.ON_NEXT_SUSPEND && isCurrentlyBackgrounded()) {
    scheduleSuspendActivationIfDue();
  }

  if (state.pendingInstallMode !== InstallMode.IMMEDIATE) {
    return;
  }

  if (state.restartSuppressed) {
    state.blockedActivation = true;
    return;
  }

  await activatePendingPackageOrReload();
}
