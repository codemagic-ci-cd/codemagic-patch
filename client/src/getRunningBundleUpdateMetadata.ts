import type { RunningBundleUpdateMetadata } from "./types";
import { ensureHydrated, state } from "./runtime";

/**
 * Returns null for bundled assets. Staging a package leaves the running bundle unchanged
 * until reload.
 */
export async function getRunningBundleUpdateMetadata(): Promise<RunningBundleUpdateMetadata | null> {
  await ensureHydrated();

  const runningPackage = state.runningPackage;

  if (!runningPackage) {
    return null;
  }

  return {
    label: runningPackage.label,
    packageHash: runningPackage.packageHash,
    releaseNotes: runningPackage.releaseNotes,
    deploymentKey: runningPackage.deploymentKey,
  };
}
