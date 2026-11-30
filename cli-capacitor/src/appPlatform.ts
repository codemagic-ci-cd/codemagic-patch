// The platform an app records: set only by `app create --platform` and `app setting
// --platform`, never as a side effect. A server that predates the field sends none.
// See cli-capacitor-tech-spec › R38.

import { UsageError } from "./errors";

export type AppPlatform = "android" | "ios";

export function isAppPlatform(value: unknown): value is AppPlatform {
  return value === "ios" || value === "android";
}

/** `--platform ios|android` as given, validated. */
export function parseAppPlatform(value: string): AppPlatform {
  if (!isAppPlatform(value)) {
    throw new UsageError(`--platform must be "ios" or "android" (got "${value}").`);
  }
  return value;
}
