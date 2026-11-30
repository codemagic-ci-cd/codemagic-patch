// The platform an app is for. Optional on the app: null means not set, and a
// server that predates the field never sets it. When set, a release for the
// other platform is refused (`409 platform-mismatch`) and `cmpatch` reads the
// platform from the app instead of a `--platform` flag.

import { HttpProblemError } from "../api/problem";
import type { App } from "./app";

export type AppPlatform = "ios" | "android";

/** Selector order. */
export const APP_PLATFORMS: readonly AppPlatform[] = ["ios", "android"];

const PLATFORM_LABELS: Record<AppPlatform, string> = {
  ios: "iOS",
  android: "Android",
};

export function isAppPlatform(value: unknown): value is AppPlatform {
  return value === "ios" || value === "android";
}

export function platformLabel(platform: AppPlatform): string {
  return PLATFORM_LABELS[platform];
}

/** App list filter: every app, one platform, or apps with none set. */
export type AppPlatformFilter = "all" | AppPlatform | "none";

/** `?platform=` value → filter; anything unrecognized shows every app. */
export function parseAppPlatformFilter(value: string | null): AppPlatformFilter {
  return isAppPlatform(value) || value === "none" ? value : "all";
}

export function filterAppsByPlatform(
  apps: readonly App[],
  filter: AppPlatformFilter,
): App[] {
  if (filter === "all") {
    return [...apps];
  }
  const wanted = filter === "none" ? null : filter;
  return apps.filter((app) => app.platform === wanted);
}

/**
 * The platform a release for this app would conflict with, or null when the
 * app has no platform or the release's platform matches.
 */
export function releasePlatformMismatch(
  appPlatform: AppPlatform | null,
  releasePlatform: string,
): { appPlatform: AppPlatform; releasePlatform: string } | null {
  return appPlatform !== null && releasePlatform !== appPlatform
    ? { appPlatform, releasePlatform }
    : null;
}

function anyPlatformLabel(platform: string): string {
  return isAppPlatform(platform) ? platformLabel(platform) : platform;
}

export function platformMismatchMessage(
  appPlatform: string,
  releasePlatform: string,
): string {
  return `This app is set to ${anyPlatformLabel(appPlatform)}, but this release is for ${anyPlatformLabel(releasePlatform)}.`;
}

/**
 * Readable text for a `409 platform-mismatch`, or null for any other error.
 * Falls back to the server's `detail` when the extension members are missing.
 */
export function platformMismatchProblemMessage(
  error: unknown,
  operation: "upload" | "promote" = "upload",
): string | null {
  if (
    !(error instanceof HttpProblemError) ||
    error.typeSuffix !== "platform-mismatch"
  ) {
    return null;
  }
  const { app_platform, request_platform } = error.extensions;
  if (typeof app_platform === "string" && typeof request_platform === "string") {
    // On a promote the server names the destination app and the source app.
    return operation === "promote"
      ? `The destination app is set to ${anyPlatformLabel(app_platform)}, but this release comes from an app set to ${anyPlatformLabel(request_platform)}.`
      : platformMismatchMessage(app_platform, request_platform);
  }
  return error.detail ?? error.title ?? "The release platform does not match the app.";
}
