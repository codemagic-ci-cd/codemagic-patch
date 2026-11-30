import NativeCodemagicPatch from "./NativeCodemagicPatch";
import { clearSuspendActivationTimer, queueRunningPackageReport, state } from "./runtime";
import { emitActiveIfDue } from "./events";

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
 * Runs when a check under `deploymentKey` names the running package as the
 * target: a different pending package would replace it at the next restart,
 * so it is discarded, and the running package moves to this deployment's
 * metrics (sdk-js-runtime Spec §Up to Date at the Running Package).
 */
export function reconcileRunningPackage(deploymentKey: string): Promise<void> {
  return queueRunningPackageReport(() => reconcile(deploymentKey));
}

async function reconcile(deploymentKey: string): Promise<void> {
  const running = state.runningPackage;
  if (!running || !(await discardStalePendingPackage(running.packageHash))) {
    return;
  }
  // An unconfirmed running package reports Applied under the key it was installed from
  // first; a staged embedded revert replaces the running package at the next restart.
  if (state.pendingPackage || state.pendingEmbeddedRevert || running.deploymentKey === deploymentKey) {
    return;
  }

  try {
    await NativeCodemagicPatch.setPackageDeploymentKey({
      packageHash: running.packageHash,
      deploymentKey,
    });
  } catch {
    return;
  }
  for (const slot of [running, state.confirmedPackage]) {
    if (slot?.packageHash === running.packageHash) {
      slot.deploymentKey = deploymentKey;
      slot.lastActiveReportedAt = null;
    }
  }
  await emitActiveIfDue(running);
}
