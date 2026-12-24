import { Injectable } from '@angular/core';
import {
  checkForUpdate,
  getRunningBundleUpdateMetadata,
  isNextVersionReady,
  notifyAppReady,
  sync,
  type RunningBundleUpdateMetadata,
  type SyncStatus,
  type UpdateCheckResult,
} from '@codemagic/capacitor-patch';

/**
 * A thin Angular wrapper around @codemagic/capacitor-patch's own API — this is the
 * worked example the root README's "Usage" section points at.
 */
@Injectable({ providedIn: 'root' })
export class PatchService {
  /** Confirm only after the app is ready so a failed startup can still roll back. */
  notifyAppReady(): Promise<void> {
    return notifyAppReady();
  }

  /**
   * The simplest integration: checks for an update, downloads it, installs it, and
   * reports app readiness, all in one call. Never throws — always resolves to a
   * status string.
   */
  sync(onProgress?: Parameters<typeof sync>[1]): Promise<SyncStatus> {
    return sync(undefined, onProgress);
  }

  /**
   * Step-by-step alternative to `sync()`, for an app that wants to show its own "an
   * update is available" prompt (using `remotePackage.releaseNotes`/`isMandatory`)
   * before downloading — see the root README's "Usage" section for the full
   * checkForUpdate/downloadUpdate/installUpdate flow this result feeds into.
   */
  checkForUpdate(): Promise<UpdateCheckResult> {
    return checkForUpdate();
  }

  /** `null` when the app is running its embedded (store-shipped) bundle. */
  runningUpdate(): Promise<RunningBundleUpdateMetadata | null> {
    return getRunningBundleUpdateMetadata();
  }

  /**
   * Whether a *different* package than the one currently running is already
   * installed and waiting for the next reload — distinct from `runningUpdate()`,
   * which describes what's executing right now. Lets a host app show its own
   * "Update ready, restart now?" prompt without confusing the two.
   */
  isNextVersionReady(): Promise<boolean> {
    return isNextVersionReady();
  }
}
