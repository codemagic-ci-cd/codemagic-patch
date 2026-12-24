import { assertArtifactConsistency, type Artifact } from "./artifact";
import {
  ArtifactError,
  CMPATCH_BUNDLE_FILE,
  type Platform,
  type ReleasePolicyDefaults,
} from "./descriptor";

/**
 * Release notes as a caller supplies them: a string sets them, `null` clears
 * them, and `undefined` leaves them to whatever applies otherwise (an artifact's
 * default on upload, the source release's on promote, the current value on
 * patch). The clients map an empty or whitespace-only notes field to `null`.
 */
export type ReleaseNotesInput = string | null | undefined;

/**
 * Upload-time policy. Seeded from `descriptor.defaults` but always supplied by the
 * caller (CLI flags / web form). Notes that are `undefined` or `null` are omitted
 * from the uploaded metadata, which the server stores as no notes.
 */
export interface UploadPolicy {
  rolloutPercentage?: number;
  isMandatory: boolean;
  disabled: boolean;
  noDuplicateReleaseError: boolean;
  releaseNotes?: ReleaseNotesInput;
}

/** Release fields that affect the published release after it is accepted. */
export interface ReleaseUploadSettings {
  rolloutPercentage?: number;
  isMandatory: boolean;
  disabled: boolean;
  /** `null`: cleared by the caller; sent as no notes. */
  releaseNotes?: ReleaseNotesInput;
}

/**
 * Publication checks that decide whether an upload is accepted.
 */
export interface ReleaseSafetyPolicy {
  fingerprintMismatch: "allow" | "block";
  duplicateRelease: "allow" | "block";
}

export interface ReleaseFormPolicies {
  uploadSettings: ReleaseUploadSettings;
  safetyPolicy: ReleaseSafetyPolicy;
}

/**
 * Split the legacy combined policy. Fingerprint blocking is the safe default;
 * callers pass "allow" only to carry an explicit approval or override.
 */
export function releaseFormPoliciesFromUploadPolicy(
  policy: UploadPolicy,
  fingerprintMismatch: ReleaseSafetyPolicy["fingerprintMismatch"] = "block",
): ReleaseFormPolicies {
  const uploadSettings: ReleaseUploadSettings = {
    rolloutPercentage: policy.rolloutPercentage,
    isMandatory: policy.isMandatory,
    disabled: policy.disabled,
  };
  if (policy.releaseNotes !== undefined) {
    uploadSettings.releaseNotes = policy.releaseNotes;
  }

  return {
    uploadSettings,
    safetyPolicy: {
      duplicateRelease: policy.noDuplicateReleaseError ? "allow" : "block",
      fingerprintMismatch,
    },
  };
}

/**
 * Build an UploadPolicy from descriptor defaults plus optional caller overrides.
 * Notes overridden with `null` stay cleared: only `undefined` inherits the
 * artifact's default.
 */
export function resolveUploadPolicy(
  defaults: ReleasePolicyDefaults,
  overrides: Partial<UploadPolicy> = {},
): UploadPolicy {
  const releaseNotes =
    overrides.releaseNotes !== undefined
      ? overrides.releaseNotes
      : defaults.releaseNotes !== ""
        ? defaults.releaseNotes
        : undefined;
  const policy: UploadPolicy = {
    rolloutPercentage: overrides.rolloutPercentage ?? defaults.rolloutPercentage,
    isMandatory: overrides.isMandatory ?? defaults.isMandatory,
    disabled: overrides.disabled ?? defaults.disabled,
    noDuplicateReleaseError:
      overrides.noDuplicateReleaseError ?? defaults.noDuplicateReleaseError,
  };
  if (releaseNotes !== undefined) {
    policy.releaseNotes = releaseNotes;
  }
  return policy;
}

/**
 * The release-relevant fields needed to build the upload multipart — the narrow
 * input the CLI upload path has on hand, without fabricating a full descriptor.
 */
export interface ReleaseFormParts {
  fingerprint: string;
  fingerprintEngine?: string;
  /** Checked by the server against the app's platform, when the app has one. */
  platform?: Platform;
  targetBinaryVersion: string;
  signature?: string;
  signatureHashAlgorithm?: string;
  bundleZip: Uint8Array;
  /** Multipart filename for the bundle part; defaults to "bundle.zip". The server ignores it. */
  bundleFile?: string;
  sourcemap?: Uint8Array;
  sourcemapFile?: string;
}

/**
 * The single source of truth for the `POST /v1/deployments/:id/releases` multipart
 * body, shared by the CLI upload path and the web. Mirrors cli/src/multipart.ts:
 * the same `metadata` field set and order (the JSON is byte-sensitive), `metadata`
 * as the FIRST part (the server enforces ordering), and the bundle uploaded verbatim.
 */
export function releaseFormFromParts(
  parts: ReleaseFormParts,
  uploadSettings: ReleaseUploadSettings,
  safetyPolicy: ReleaseSafetyPolicy,
): FormData {
  if ((parts.sourcemap !== undefined) !== (parts.sourcemapFile !== undefined)) {
    throw new ArtifactError("sourcemap bytes and sourcemapFile must be provided together");
  }

  const metadata: Record<string, unknown> = {
    disabled: uploadSettings.disabled,
    fingerprint: parts.fingerprint,
    is_mandatory: uploadSettings.isMandatory,
    no_duplicate_release_error: safetyPolicy.duplicateRelease === "allow",
    rollout_percentage: uploadSettings.rolloutPercentage,
    target_binary_version: parts.targetBinaryVersion,
  };
  if (safetyPolicy.fingerprintMismatch === "block") {
    metadata.block_on_fingerprint_mismatch = true;
  }
  if (parts.fingerprintEngine !== undefined && parts.fingerprintEngine.length > 0) {
    metadata.fingerprint_engine = parts.fingerprintEngine;
  }
  if (parts.platform !== undefined) {
    metadata.platform = parts.platform;
  }
  // Cleared notes are omitted: the server stores an upload without notes as
  // null, and the metadata JSON keeps the field set an older client sent.
  if (typeof uploadSettings.releaseNotes === "string") {
    metadata.release_notes = uploadSettings.releaseNotes;
  }
  if (parts.signature !== undefined) {
    metadata.signature = parts.signature;
  }
  if (parts.signatureHashAlgorithm !== undefined) {
    metadata.signature_hash_algorithm = parts.signatureHashAlgorithm;
  }

  const form = new FormData();
  form.set("metadata", JSON.stringify(metadata));
  form.set(
    "bundle",
    new Blob([parts.bundleZip], { type: "application/zip" }),
    parts.bundleFile ?? CMPATCH_BUNDLE_FILE,
  );
  if (parts.sourcemap !== undefined && parts.sourcemapFile !== undefined) {
    form.set(
      "sourcemap",
      new Blob([parts.sourcemap], { type: "application/octet-stream" }),
      parts.sourcemapFile,
    );
  }
  return form;
}

/**
 * Convenience over {@link releaseFormFromParts} for callers that already hold a full
 * Artifact (the web after `parseArtifact`, or a `.cmpatch` re-upload). The CLI upload
 * path uses `releaseFormFromParts` directly.
 */
export function artifactToReleaseForm(
  artifact: Artifact,
  uploadSettings: ReleaseUploadSettings,
  safetyPolicy: ReleaseSafetyPolicy,
): FormData {
  assertArtifactConsistency(artifact);
  const { descriptor } = artifact;
  return releaseFormFromParts(
    {
      fingerprint: descriptor.fingerprint,
      fingerprintEngine: descriptor.fingerprintEngine,
      platform: descriptor.platform,
      targetBinaryVersion: descriptor.targetBinaryVersion,
      signature: descriptor.signature,
      signatureHashAlgorithm: descriptor.signatureHashAlgorithm,
      bundleZip: artifact.bundleZip,
      bundleFile: descriptor.bundleFile,
      sourcemap: artifact.sourcemap,
      sourcemapFile: descriptor.sourcemapFile,
    },
    uploadSettings,
    safetyPolicy,
  );
}
