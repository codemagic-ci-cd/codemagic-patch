// Ported near-verbatim from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/manifest.ts (Apache-2.0). Only the `./types` import path changed to match
// this repository's ./types.ts (see specs/adr/0008-unified-error-taxonomy.md for what
// moved out of it) — none of the logic below was touched.
//
// The release-age rule (`parseReleasedAt`, `isOlderThanBinary`, `SelectedTarget.releasedAt`,
// and `selectTarget()` no longer comparing the fallback with the running package) is
// ported verbatim from the same file at the internal monorepo's commit
// a91334717c3e925095746946c6ce768bf36bb34a (CMP-176).

import type { ManifestResponse } from './types';

// ---------------------------------------------------------------------------
// Selected target — the result of manifest evaluation
// ---------------------------------------------------------------------------

export interface SelectedTarget {
  packageHash: string;
  releaseLabel: string;
  patchUrl: string | undefined;
  patchSize: number | undefined;
  fullBundleUrl: string;
  fullBundleSize: number;
  isMandatory: boolean;
  releaseNotes: string | undefined;
  signature: string | undefined;
  /** Release time in Unix ms, or null when unknown. */
  releasedAt: number | null;
  /** Whether this target came from previous_package_info fallback. */
  isPreviousFallback: boolean;
}

// ---------------------------------------------------------------------------
// Manifest evaluation helpers
// ---------------------------------------------------------------------------

/** True when target_package_hash equals the currently running package — no update needed. */
export function isNoOp(manifest: ManifestResponse, runningPackageHash: string): boolean {
  return manifest.target_package_hash === runningPackageHash;
}

/** True when target_package_hash is null — revert to embedded binary. */
export function isBinaryRevert(manifest: ManifestResponse): boolean {
  return manifest.target_package_hash === null;
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** A manifest `released_at` in Unix ms; null when absent or unparsable. */
export function parseReleasedAt(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_DATE_TIME.test(value)) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * True when the release was made before this binary was built. Either time
 * unknown means not older; equal times are not older.
 */
export function isOlderThanBinary(releasedAt: number | null, buildTime: number | null): boolean {
  return releasedAt !== null && buildTime !== null && releasedAt < buildTime;
}

// ---------------------------------------------------------------------------
// Target selection — PROTOCOL.md manifest handling steps
// ---------------------------------------------------------------------------

export interface SignatureVerifier {
  (signature: string | undefined, packageHash: string): boolean;
}

/**
 * Select the target package from a manifest.
 *
 * Picks the designated target (client/specs/sdk-js-runtime/Spec.md §Manifest
 * Handling): the root when rollout allows it, otherwise `previous_package_info`.
 * Whether the designated target is older than the binary, or equals the running
 * package, is the caller's call.
 *
 * @param manifest - Validated manifest (non-null target, not no-op)
 * @param rolloutEligible - Whether the installation passes rollout for the root target
 * @param verifySignature - Optional signature verifier. Returns true if valid.
 * @returns Selected target, or null if no eligible target exists
 */
export function selectTarget(
  manifest: ManifestResponse,
  rolloutEligible: boolean,
  verifySignature?: SignatureVerifier,
): SelectedTarget | null {
  const targetHash = manifest.target_package_hash;

  if (targetHash === null) {
    return null;
  }

  // Rollout allows the latest target → select the root manifest package
  if (rolloutEligible) {
    // When a verifier is supplied, enforce the selected target's signature
    if (verifySignature) {
      if (!verifySignature(manifest.signature, targetHash)) {
        return null;
      }
    }

    return {
      packageHash: targetHash,
      releaseLabel: manifest.release_label!,
      patchUrl: manifest.patch_url,
      patchSize: manifest.patch_size,
      fullBundleUrl: manifest.full_bundle_url!,
      fullBundleSize: manifest.full_bundle_size!,
      isMandatory: manifest.is_mandatory!,
      releaseNotes: manifest.release_notes,
      signature: manifest.signature,
      releasedAt: parseReleasedAt(manifest.released_at),
      isPreviousFallback: false,
    };
  }

  // Rollout blocks the latest target → try the previous_package_info fallback
  const prev = manifest.previous_package_info;

  if (!prev) {
    return null;
  }

  // Verify the previous_package_info signature when a verifier is supplied
  if (verifySignature) {
    if (!verifySignature(prev.signature, prev.package_hash)) {
      // Signature verification failed for fallback — discard, no-op
      return null;
    }
  }

  // Select previous_package_info with its own artifact URLs
  return {
    packageHash: prev.package_hash,
    releaseLabel: prev.release_label,
    patchUrl: prev.patch_url,
    patchSize: prev.patch_size,
    fullBundleUrl: prev.full_bundle_url,
    fullBundleSize: prev.full_bundle_size,
    isMandatory: prev.is_mandatory,
    releaseNotes: prev.release_notes,
    signature: prev.signature,
    releasedAt: parseReleasedAt(prev.released_at),
    isPreviousFallback: true,
  };
}
