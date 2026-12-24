/** Native owns storage and cryptography. Keep bridge methods scoped to package operations. */

import { TurboModuleRegistry, type TurboModule } from "react-native";

export type NativeBootSource = "embedded" | "current" | "pending";

export interface NativeFailedInstall {
  packageHash: string;
  reason: string;
  failedAt: string;
}

export interface NativeBootState {
  // One of `NativeBootSource`'s values. Typed `string` at the boundary because
  // RN 0.76's ObjC++ codegen rejects string-literal unions as struct fields; JS
  // narrows it back to `NativeBootSource` on read.
  bootSource: string;
  runningPackageHash: string | null;
  confirmedPackageHash: string | null;
  pendingPackageHash: string | null;
  previousPackageHash: string | null;
  failedInstall: NativeFailedInstall | null;
  /**
   * Android 11+ reports the previous process's exit reason. Cache it at boot for failure
   * reports.
   */
  androidPreviousProcessExit: string | null;
}

export type NativeManifestSource = "running-package" | "embedded-package" | "binary-version";

export interface NativeManifestContext {
  deploymentKey: string;
  binaryVersion: string | null;
  /**
   * `buildTime` from the app's `CodemagicPatchBuild.json`, Unix ms (a double:
   * it does not fit int32). Null when the record or the member is missing.
   */
  buildTime: number | null;
  runningPackageHash: string | null;
  /**
   * `embeddedPackageHash` from the app's build record when its embedded pair is
   * usable and no OTA package is running; null otherwise.
   */
  embeddedPackageHash: string | null;
  deviceId: string;
  publicKeyConfigured: boolean;
}

// React Native 0.76 codegen rejects union returns. Native code must supply manifestJson on
// success and a null value with source "binary-version" on "not-found".
export interface NativeManifestFetchResult {
  // `status` is "ok" | "not-found"; `source` is one of `NativeManifestSource`.
  // Both typed `string` because RN 0.76's ObjC++ codegen rejects string-literal
  // unions as struct fields. The status/manifestJson correlation is a native
  // runtime contract upheld by the module, not the type:
  //   - "ok"        → `manifestJson` is a non-null JSON string
  //   - "not-found" → `manifestJson` is null and `source` is "binary-version"
  status: string;
  source: string;
  manifestJson: string | null;
  metaJson: string | null;
  context: NativeManifestContext;
}

export interface NativePackageMetadata {
  package_hash: string;
  binary_version: string;
  deployment_key: string;
  label: string;
  is_mandatory: boolean;
  release_notes: string | null;
  installed_at: string;
  // "patch" | "full_bundle"; typed `string` for RN 0.76 codegen compatibility.
  source: string;
  signature_verified?: boolean;
  released_at_ms?: number;
  success_reported_at?: string | null;
  last_active_reported_at?: string | null;
}

export type NativeUpdateArtifactType = "patch" | "full_bundle";

export interface NativePendingUpdateMetadataInput {
  label: string;
  isMandatory: boolean;
  releaseNotes: string | null;
  signatureVerified?: boolean;
  /** Release time, Unix ms; native stores it as `update.json.released_at_ms`. */
  releasedAt?: number;
}

export interface NativeDownloadUpdateRequest {
  packageHash: string;
  // One of `NativeUpdateArtifactType`. Typed `string` for RN 0.76 codegen
  // compatibility (JS literals are still assignable on write).
  artifactType: string;
  url: string;
  /** Written to `download.json.deployment_key`; an install must name the same key. */
  deploymentKey: string;
  expectedBytes?: number;
  metadata: NativePendingUpdateMetadataInput;
}

export interface NativeFetchManifestRequest {
  /** Deployment for this check; omitted: the E2E override, else the native resource. */
  deploymentKey?: string;
}

export interface NativeInstallUpdateRequest {
  packageHash: string;
  /** Must equal `download.json.deployment_key`; written to `update.json.deployment_key`. */
  deploymentKey: string;
}

export interface NativeSetPackageDeploymentKeyRequest {
  packageHash: string;
  deploymentKey: string;
  /** The label and notes `deploymentKey`'s deployment gives this package. */
  label: string;
  releaseNotes: string | null;
}

export interface NativeDiscardPendingUpdateRequest {
  packageHash: string;
}

export interface NativeJwtVerificationRequest {
  jwt: string;
  contentHash: string;
}

export interface Spec extends TurboModule {
  getBootState(): Promise<NativeBootState>;
  fetchManifest(request: NativeFetchManifestRequest): Promise<NativeManifestFetchResult>;
  getDeviceId(): Promise<string>;
  getPackageMetadata(packageHash: string): Promise<NativePackageMetadata | null>;

  enqueueMetricEvent(eventJson: string): Promise<void>;

  downloadUpdate(request: NativeDownloadUpdateRequest): Promise<void>;
  installUpdate(request: NativeInstallUpdateRequest): Promise<void>;
  confirmPendingUpdate(): Promise<void>;
  setPackageDeploymentKey(request: NativeSetPackageDeploymentKeyRequest): Promise<void>;
  discardPendingUpdate(request: NativeDiscardPendingUpdateRequest): Promise<void>;
  stageEmbeddedRevert(): Promise<void>;
  clearUpdatesForTests(): Promise<void>;
  reloadBundle(): Promise<void>;

  verifyJwtSignature(request: NativeJwtVerificationRequest): Promise<boolean>;
}

// react-native-web exports no TurboModuleRegistry. A universal app evaluates
// the SDK in its web bundle, and so does the native build of an Expo Router
// app with `web.output: "server"`.
export const hasNativeModule = TurboModuleRegistry != null;

function unavailableModule(): Spec {
  const reject = () =>
    Promise.reject(
      new Error(
        "@codemagic/react-native-patch has no native module on this platform; updates apply to iOS and Android builds only.",
      ),
    );
  return new Proxy({} as Spec, { get: () => reject });
}

// Resolved at module load. If the TurboModule isn't registered (autolinking
// failed, host app needs a rebuild), getEnforcing throws here and the JS bundle
// fails to evaluate — surfacing the build error loudly at app boot instead of
// degrading into recoverable runtime failures at the first SDK call.
const NativeCodemagicPatch: Spec = hasNativeModule
  ? TurboModuleRegistry.getEnforcing<Spec>("NativeCodemagicPatch")
  : unavailableModule();

export default NativeCodemagicPatch;
