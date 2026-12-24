import { ensureHydrated, state } from "./runtime";

/** A staged embedded revert clears the pending slot, so it still returns false. */
export async function isNextVersionReady(): Promise<boolean> {
  await ensureHydrated();

  // A non-null pending slot alone does not mean a newer version is waiting. On
  // the first boot of a pending package (state table row 3) `pendingPackage`
  // *is* the running package until `notifyAppReady()` promotes it, so only a
  // pending hash that differs from the running hash counts as "next". While
  // the embedded bundle runs there is no running hash, so any pending package
  // counts.
  return (
    state.pendingPackage != null &&
    state.pendingPackage.packageHash !== state.runningPackage?.packageHash
  );
}
