// Capacitor has no native fingerprint. Use a stable value per binary version because the
// server shares releases across matching fingerprints.

export const BINARY_VERSION_FINGERPRINT_PREFIX = "binary-version:";

/**
 * The value this CLI sends as a release's `fingerprint`. The prefix cannot occur
 * in a computed fingerprint (those are hex digests), so a server or dashboard can
 * always tell "scoped to its binary version" from "hash of a native project".
 */
export function binaryVersionFingerprint(targetBinaryVersion: string): string {
  return `${BINARY_VERSION_FINGERPRINT_PREFIX}${targetBinaryVersion}`;
}
