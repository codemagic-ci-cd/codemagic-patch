// Adapted from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/manifest.ts (Apache-2.0). Release age checks from
// a91334717c3e925095746946c6ce768bf36bb34a. See specs/adr/0008-unified-error-taxonomy.md.

import type { ManifestResponse } from './types';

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
  isPreviousFallback: boolean;
}

export function isNoOp(manifest: ManifestResponse, runningPackageHash: string): boolean {
  return manifest.target_package_hash === runningPackageHash;
}

/** A null target instructs the client to restore the embedded bundle. */
export function isBinaryRevert(manifest: ManifestResponse): boolean {
  return manifest.target_package_hash === null;
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** Unix milliseconds, or null for missing or invalid timestamps. */
export function parseReleasedAt(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_DATE_TIME.test(value)) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function isOlderThanBinary(releasedAt: number | null, buildTime: number | null): boolean {
  return releasedAt !== null && buildTime !== null && releasedAt < buildTime;
}

export interface SignatureVerifier {
  (signature: string | undefined, packageHash: string): boolean;
}

/**
 * Rollout selects the primary or fallback package. The caller still checks
 * the release age and whether the package is already running.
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

  if (rolloutEligible) {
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

  const prev = manifest.previous_package_info;

  if (!prev) {
    return null;
  }

  if (verifySignature) {
    if (!verifySignature(prev.signature, prev.package_hash)) {
      return null;
    }
  }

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
