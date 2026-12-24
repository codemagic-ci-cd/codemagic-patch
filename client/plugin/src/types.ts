/** Deployment keys differ by platform. Configure only the platforms the app builds. */
export interface CodemagicPatchPlatformConfig {
  /** `CodemagicPatchDeploymentKey` — deployment identifier for manifest fetches. */
  deploymentKey: string;
  /** `CodemagicPatchDownloadBaseUrl` — base URL for manifest and artifact downloads. */
  downloadBaseUrl: string;
  /** `CodemagicPatchApiUrl` — base URL for metrics event submission. */
  apiUrl: string;
  /** `CodemagicPatchPublicKey` — optional PEM key; only needed for client-side signature enforcement. */
  publicKey?: string;
  /**
   * `CodemagicPatchMaxLaunchAttempts` — optional positive integer. Consecutive
   * launches a pending update may boot without `notifyAppReady()` before the
   * SDK rolls it back. Defaults to 2 in the native SDK when omitted.
   */
  maxLaunchAttempts?: number;
}

export interface CodemagicPatchPluginProps {
  ios?: CodemagicPatchPlatformConfig;
  android?: CodemagicPatchPlatformConfig;
}
