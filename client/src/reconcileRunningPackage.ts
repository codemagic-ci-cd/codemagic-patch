import NativeCodemagicPatch from "./NativeCodemagicPatch";
import { clearSuspendActivationTimer, queueRunningPackageReport, state } from "./runtime";
import { emitActiveIfDue } from "./events";
import type { SelectedTarget } from "./manifest";

async function discardStalePendingPackage(runningHash: string): Promise<boolean> {
  const pending = state.pendingPackage;
  if (!pending || pending.packageHash === runningHash) {
    return true;
  }
  try {
    await NativeCodemagicPatch.discardPendingUpdate({ packageHash: pending.packageHash });
  } catch {
    return false;
  }
  if (state.pendingPackage === pending) {
    state.pendingPackage = null;
    state.pendingInstallMode = null;
    state.pendingMinimumBackgroundDuration = 0;
    clearSuspendActivationTimer();
    state.blockedActivation = false;
  }
  return true;
}

/**
 * Clear a different pending package so it cannot replace the intended running package on
 * restart.
 */
export function reconcileRunningPackage(
  deploymentKey: string,
  release: SelectedTarget,
): Promise<void> {
  return queueRunningPackageReport(() => reconcile(deploymentKey, release));
}

async function reconcile(deploymentKey: string, release: SelectedTarget): Promise<void> {
  const running = state.runningPackage;
  if (!running || !(await discardStalePendingPackage(running.packageHash))) {
    return;
  }
  // An unconfirmed running package reports Applied under the key it was installed from
  // first; a staged embedded revert replaces the running package at the next restart.
  if (state.pendingPackage || state.pendingEmbeddedRevert || running.deploymentKey === deploymentKey) {
    return;
  }

  // Labels are per deployment, so the package takes the new deployment's label and notes.
  const label = release.releaseLabel;
  const releaseNotes = release.releaseNotes ?? null;
  try {
    await NativeCodemagicPatch.setPackageDeploymentKey({
      packageHash: running.packageHash,
      deploymentKey,
      label,
      releaseNotes,
    });
  } catch {
    return;
  }
  for (const slot of [running, state.confirmedPackage]) {
    if (slot?.packageHash === running.packageHash) {
      slot.deploymentKey = deploymentKey;
      slot.label = label;
      slot.releaseNotes = releaseNotes;
      slot.lastActiveReportedAt = null;
    }
  }
  await emitActiveIfDue(running);
}
