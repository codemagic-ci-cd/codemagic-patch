// Adapted from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/index.ts. Capacitor uses start() in place of wrap().

export { checkForUpdate } from './checkForUpdate';
export { downloadUpdate } from './downloadUpdate';
export { getRunningBundleUpdateMetadata } from './getRunningBundleUpdateMetadata';
export { installUpdate } from './installUpdate';
export { isNextVersionReady } from './isNextVersionReady';
export { notifyAppReady } from './notifyAppReady';
export { start } from './start';
export { sync } from './sync';
export { allowRestart, disallowRestart, ensureHydrated as hydrate, restartApp } from './runtime';

export { CheckFrequency, InstallMode } from './types';
export type {
  DownloadProgress,
  EmbeddedRevertUpdate,
  InstallOptions,
  InstallTarget,
  LocalPackage,
  RemotePackage,
  RunningBundleUpdateMetadata,
  StartOptions,
  SyncOptions,
  SyncStatus,
  UpdateCheckResult,
} from './types';
