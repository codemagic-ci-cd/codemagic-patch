// Ported verbatim from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/getRunningBundleUpdateMetadata.ts (Apache-2.0). No changes.

import { ensureHydrated, state } from './runtime';
import type { RunningBundleUpdateMetadata } from './types';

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
