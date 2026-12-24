import { type ConfigPlugin, withInfoPlist } from 'expo/config-plugins';
import type { CodemagicPatchPlatformConfig } from './types';

export function applyIosInfoPlist(
  plist: Record<string, unknown>,
  ios: CodemagicPatchPlatformConfig,
): Record<string, unknown> {
  plist.CodemagicPatchDeploymentKey = ios.deploymentKey;
  plist.CodemagicPatchDownloadBaseUrl = ios.downloadBaseUrl;
  plist.CodemagicPatchApiUrl = ios.apiUrl;
  if (ios.publicKey) {
    plist.CodemagicPatchPublicKey = ios.publicKey;
  }
  if (ios.maxLaunchAttempts !== undefined) {
    plist.CodemagicPatchMaxLaunchAttempts = ios.maxLaunchAttempts;
  }
  return plist;
}

export const withIosConfig: ConfigPlugin<CodemagicPatchPlatformConfig> = (config, ios) =>
  withInfoPlist(config, (cfg) => {
    applyIosInfoPlist(cfg.modResults as Record<string, unknown>, ios);
    return cfg;
  });
