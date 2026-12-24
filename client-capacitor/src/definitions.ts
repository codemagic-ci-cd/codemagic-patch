/**
 * Native owns storage, boot selection and cryptography. Capacitor supports discriminated
 * unions without changing the wire format
 * (specs/adr/0001-fork-protocol-layer-propose-patch-core.md).
 */

import type { Plugin } from '@capacitor/core';

export type BootSource = 'embedded' | 'current' | 'pending';

/** A previously attempted install that failed to reach `confirmPendingUpdate()`. */
export interface FailedInstall {
  packageHash: string;
  reason: string;
  failedAt: string;
}

export interface BootState {
  bootSource: BootSource;
  runningPackageHash: string | null;
  confirmedPackageHash: string | null;
  pendingPackageHash: string | null;
  previousPackageHash: string | null;
  failedInstall: FailedInstall | null;
  /** Previous process exit reason on Android 11+. Null when unavailable or on iOS. */
  androidPreviousProcessExit: string | null;
}

export type ManifestSource = 'running-package' | 'embedded-package' | 'binary-version';

export interface ManifestContext {
  deploymentKey: string;
  binaryVersion: string | null;
  /** Binary build time in Unix milliseconds, or null when missing from the build record. */
  buildTime: number | null;
  runningPackageHash: string | null;
  /**
   * `embeddedPackageHash` from the app's build record when the embedded bundle is
   * running and the record carries a usable embedded pair; null otherwise.
   */
  embeddedPackageHash: string | null;
  deviceId: string;
  publicKeyConfigured: boolean;
}

/** Metadata can arrive independently of the manifest result. */
export type ManifestFetchResult =
  | {
      status: 'ok';
      source: ManifestSource;
      manifestJson: string;
      metaJson: string | null;
      context: ManifestContext;
    }
  | {
      status: 'not-found';
      /** Always `'binary-version'` — a 404 on the primary path retries the fallback before giving up. */
      source: 'binary-version';
      manifestJson: null;
      metaJson: string | null;
      context: ManifestContext;
    };

export interface PackageMetadata {
  packageHash: string;
  binaryVersion: string;
  deploymentKey: string;
  label: string;
  isMandatory: boolean;
  releaseNotes: string | null;
  installedAt: string;
  source: 'patch' | 'full_bundle';
  signatureVerified?: boolean;
  successReportedAt?: string | null;
  lastActiveReportedAt?: string | null;
}

export type UpdateArtifactType = 'patch' | 'full_bundle';

export interface PendingUpdateMetadataInput {
  label: string;
  isMandatory: boolean;
  releaseNotes: string | null;
  signatureVerified?: boolean;
  /** Release time, Unix ms; native stores it as `update.json.released_at_ms`. */
  releasedAt?: number;
}

export interface FetchManifestRequest {
  /** Overrides the configured deployment key for this fetch. */
  deploymentKey?: string;
}

export interface DownloadUpdateRequest {
  packageHash: string;
  artifactType: UpdateArtifactType;
  url: string;
  expectedBytes?: number;
  /** Deployment key from the check that offered the package. Stored in `update.json` as `deployment_key`. */
  deploymentKey: string;
  metadata: PendingUpdateMetadataInput;
}

export interface InstallUpdateRequest {
  packageHash: string;
  /**
   * Deployment key used to download the package. Native rejects with `NOT_DOWNLOADED` if
   * a later download replaced the package under another key.
   */
  deploymentKey: string;
}

export interface SetPackageDeploymentKeyRequest {
  packageHash: string;
  deploymentKey: string;
  /** The label and notes `deploymentKey`'s deployment gives this package. */
  label: string;
  releaseNotes: string | null;
}

export interface DiscardPendingUpdateRequest {
  packageHash: string;
}

export interface JwtVerificationRequest {
  jwt: string;
  contentHash: string;
}

/** Branch on code. Error messages may change. */
export enum CodemagicPatchErrorCode {
  Unimplemented = 'UNIMPLEMENTED',
  UnsupportedOnWeb = 'UNSUPPORTED_ON_WEB',
  /** A required `capacitor.config.ts` plugin option is missing or malformed (see ADR-0003). */
  ConfigurationInvalid = 'CONFIGURATION_INVALID',
  NetworkError = 'NETWORK_ERROR',
  /** `manifest.json` was fetched but failed schema validation (`src/protocol/parser.ts`). */
  InvalidManifest = 'INVALID_MANIFEST',
  /** A signature-enforced target's JWT did not verify against the configured public key. */
  SignatureMismatch = 'SIGNATURE_MISMATCH',
  IntegrityError = 'INTEGRITY_ERROR',
  DownloadInProgress = 'DOWNLOAD_IN_PROGRESS',
  SyncInProgress = 'SYNC_IN_PROGRESS',
  /** `installUpdate()` was called for a package with no completed download, or whose download was replaced by a later one. */
  NotDownloaded = 'NOT_DOWNLOADED',
  /** `downloadUpdate()`/`installUpdate()` called with a target that isn't the current update-check result. */
  InvalidUpdateTarget = 'INVALID_UPDATE_TARGET',
  /**
   * An argument was missing or invalid. Thrown for an invalid `deploymentKey` in
   * `checkForUpdate()`, or for a blank required field on a direct native plugin call.
   */
  InvalidArgument = 'INVALID_ARGUMENT',
}

export class CodemagicPatchError extends Error {
  constructor(
    public readonly code: CodemagicPatchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CodemagicPatchError';
  }
}

/** Capacitor supplies the listener methods at runtime. */
export interface CodemagicPatchPlugin extends Plugin {
  getBootState(): Promise<BootState>;

  /**
   * An explicit deployment key also scopes cached manifest state, the response context and
   * any rejection.
   */
  fetchManifest(options: FetchManifestRequest): Promise<ManifestFetchResult>;

  /** Stable per installation for rollout bucketing. */
  getDeviceId(): Promise<{ deviceId: string }>;

  getPackageMetadata(options: { packageHash: string }): Promise<{ metadata: PackageMetadata | null }>;

  /** Native owns delivery after the event reaches the write-ahead log. */
  enqueueMetricEvent(options: { eventJson: string }): Promise<void>;

  downloadUpdate(options: DownloadUpdateRequest): Promise<void>;

  /** Stage the package without switching the running WebView. */
  installUpdate(options: InstallUpdateRequest): Promise<void>;

  /**
   * Confirm in state.json, the source of truth on cold boot
   * (specs/adr/0004-update-application-and-boot-selection.md).
   */
  confirmPendingUpdate(): Promise<void>;

  /**
   * Updates `update.json.deployment_key`, `label` and `release_notes` on an installed package and
   * clears `last_active_reported_at` when a check under another deployment key finds the package current.
   */
  setPackageDeploymentKey(options: SetPackageDeploymentKeyRequest): Promise<void>;

  /**
   * Clears `state.json.pending` and its launch counters if the pending package matches
   * `packageHash`. Does nothing otherwise.
   */
  discardPendingUpdate(options: DiscardPendingUpdateRequest): Promise<void>;

  /** Stage a return to bundled assets for a null target hash. */
  stageEmbeddedRevert(): Promise<void>;

  /** Test-only reset. */
  clearUpdatesForTests(): Promise<void>;

  /** Reload the WebView to activate the selected package. */
  reloadBundle(): Promise<void>;

  /** Verify the release JWT against the configured key. */
  verifyJwtSignature(options: JwtVerificationRequest): Promise<{ valid: boolean }>;
}
