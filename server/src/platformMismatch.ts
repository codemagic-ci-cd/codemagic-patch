import type { AppPlatform } from "./domain/types";

/** An app's recorded platform and the different one a request was for. */
export interface PlatformMismatch {
  appPlatform: AppPlatform;
  requestPlatform: AppPlatform;
}

/** Either side unrecorded or not named passes. */
export function findPlatformMismatch(
  appPlatform: AppPlatform | null,
  requestPlatform: AppPlatform | null | undefined,
): PlatformMismatch | null {
  if (appPlatform === null || requestPlatform == null) {
    return null;
  }

  return appPlatform === requestPlatform
    ? null
    : { appPlatform, requestPlatform };
}

/** A promote's request platform is the source release's app's. */
export function platformMismatchDetail(
  mismatch: PlatformMismatch,
  operation: "promote" | "request",
): string {
  return operation === "promote"
    ? `The destination app is an ${mismatch.appPlatform} app, and the release comes from an ${mismatch.requestPlatform} app.`
    : `This app is an ${mismatch.appPlatform} app, and the request is for ${mismatch.requestPlatform}.`;
}
