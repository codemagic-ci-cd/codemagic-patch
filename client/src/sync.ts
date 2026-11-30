import {
  CodemagicPatchErrorCode,
  type CodemagicPatchErrorCodeType,
  type DownloadProgress,
  InstallMode,
  type RemotePackage,
  type SyncFailure,
  type SyncOptions,
  type SyncResult,
  type SyncStatus,
} from "./types";
import { state } from "./runtime";
import { checkForUpdate } from "./checkForUpdate";
import { downloadUpdate } from "./downloadUpdate";
import { DEFAULT_INSTALL_MODE, installUpdate } from "./installUpdate";
import { notifyAppReady } from "./notifyAppReady";

const SDK_ERROR_CODES: ReadonlySet<string> = new Set(
  Object.values(CodemagicPatchErrorCode),
);

function resolveSyncInstallMode(
  remotePackage: RemotePackage,
  options?: SyncOptions,
): InstallMode {
  if (remotePackage.isMandatory) {
    return options?.mandatoryInstallMode ?? InstallMode.IMMEDIATE;
  }

  return options?.installMode ?? DEFAULT_INSTALL_MODE;
}

/**
 * Confirms the running bundle, checks for an update, downloads it, and installs it.
 * Never throws. A failure resolves with status `"error"` and its reason in `failure`.
 * An invalid `options.deploymentKey` logs a warning and resolves with status `"error"`
 * instead of falling back to the default key. An unknown key resolves with status
 * `"up-to-date"`.
 */
export async function sync(
  options?: SyncOptions,
  onProgress?: (progress: DownloadProgress) => void,
): Promise<SyncResult> {
  if (state.syncInProgress) {
    return { status: "sync-in-progress", failure: null };
  }

  state.syncInProgress = true;
  state.lastSyncError = null;
  state.lastSyncStatus = "checking";

  try {
    return { status: await runUpdateCycle(options, onProgress), failure: null };
  } catch (error) {
    // sync() does not throw — returns "error" status (Spec §Error Handling)
    const failure = toSyncFailure(error);
    state.lastSyncStatus = "error";
    state.lastSyncError = failure.message;
    warnSyncFailure(failure);
    return { status: "error", failure };
  } finally {
    state.syncInProgress = false;
  }
}

async function runUpdateCycle(
  options?: SyncOptions,
  onProgress?: (progress: DownloadProgress) => void,
): Promise<SyncStatus> {
  // sync() internally calls notifyAppReady() at the start (Spec §notifyAppReady Usage)
  await notifyAppReady();

  const updateCheck = await checkForUpdate(options?.deploymentKey);

  if (updateCheck.action === "up-to-date") {
    state.lastSyncStatus = "up-to-date";
    return "up-to-date";
  }

  if (updateCheck.action === "embedded-revert") {
    state.lastSyncStatus = "installing";
    await installUpdate(updateCheck, {
      installMode: options?.installMode ?? DEFAULT_INSTALL_MODE,
      minimumBackgroundDuration: options?.minimumBackgroundDuration,
    });
    state.lastSyncStatus = "embedded-revert-applied";
    return "embedded-revert-applied";
  }

  if (updateCheck.remotePackage.previouslyFailed) {
    state.lastSyncStatus = "up-to-date";
    return "up-to-date";
  }

  state.lastSyncStatus = "downloading";
  const localPackage = await downloadUpdate(updateCheck.remotePackage, onProgress);

  state.lastSyncStatus = "installing";
  await installUpdate(localPackage, {
    installMode: resolveSyncInstallMode(updateCheck.remotePackage, options),
    minimumBackgroundDuration: options?.minimumBackgroundDuration,
  });

  state.lastSyncStatus = "update-installed";
  return "update-installed";
}

// The code is read from any Error, not only CodemagicPatchError: native
// rejections arrive as plain bridge errors whose `code` is already the SDK's
// public error code.
function toSyncFailure(error: unknown): SyncFailure {
  if (!(error instanceof Error)) {
    return { code: "UNKNOWN", message: "Unknown sync error" };
  }

  const code: unknown = (error as { code?: unknown }).code;
  return {
    code:
      typeof code === "string" && SDK_ERROR_CODES.has(code)
        ? (code as CodemagicPatchErrorCodeType)
        : "UNKNOWN",
    message: error.message,
  };
}

// A wrapped root without `onSyncComplete` never sees the "error" result, so in
// development the reason still reaches Metro. An invalid deploymentKey is the
// app's own mistake and warns in release builds too.
function warnSyncFailure(failure: SyncFailure): void {
  const invalidArgument = failure.code === CodemagicPatchErrorCode.INVALID_ARGUMENT;
  if (invalidArgument || (typeof __DEV__ !== "undefined" && __DEV__)) {
    console.warn(`[codemagic-patch] sync failed: ${failure.message}`);
  }
}
