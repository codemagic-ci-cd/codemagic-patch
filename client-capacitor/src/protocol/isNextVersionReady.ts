// Ported verbatim from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/isNextVersionReady.ts (Apache-2.0, client v0.5.0). No changes. New in the
// upstream RN SDK's v0.4.0 release (2026-09-14, df4fc688); unchanged since.

import { ensureHydrated, state } from './runtime';

/** A staged embedded revert clears the pending slot, so it still returns false. */
export async function isNextVersionReady(): Promise<boolean> {
  await ensureHydrated();

  // A non-null pending slot alone does not mean a newer version is waiting. On
  // the first boot of a pending package (state table row 3) `pendingPackage`
  // *is* the running package until `notifyAppReady()` promotes it, so only a
  // pending hash that differs from the running hash counts as "next". While
  // the embedded bundle runs there is no running hash, so any pending package
  // counts.
  return state.pendingPackage != null && state.pendingPackage.packageHash !== state.runningPackage?.packageHash;
}
