import { CodemagicPatchError, CodemagicPatchErrorCode } from "./types";
import { state } from "./runtime";

// The key becomes one URL path segment: unreserved characters only, never a dot segment.
const DEPLOYMENT_KEY_PATTERN = /^[A-Za-z0-9_.~-]+$/;

/**
 * Checks a `deploymentKey` option. `undefined` means not given; any other
 * value that is not a usable key throws, never falling back to the native key.
 */
export function assertDeploymentKeyOption(value: unknown): asserts value is string | undefined {
  if (value === undefined) {
    return;
  }
  if (
    typeof value !== "string" ||
    !DEPLOYMENT_KEY_PATTERN.test(value) ||
    value === "." ||
    value.includes("..")
  ) {
    throw new CodemagicPatchError(
      CodemagicPatchErrorCode.INVALID_ARGUMENT,
      'deploymentKey is not a valid deployment key. A key contains only ASCII letters, digits, "-", "_", ".", and "~". Copy it from the Patch dashboard or CLI, or omit deploymentKey to use the default.',
    );
  }
}

/** Warns once per process when an update check uses another key than the check before it. */
export function noteCheckDeploymentKey(deploymentKey: string): void {
  const previous = state.lastCheckDeploymentKey;
  state.lastCheckDeploymentKey = deploymentKey;
  if (previous === null || previous === deploymentKey || state.deploymentKeySwitchWarned) {
    return;
  }
  state.deploymentKeySwitchWarned = true;
  console.warn(
    "[codemagic-patch] This update check uses a different deployment key from the previous check, which switches the device between deployments. Pass the same deploymentKey on every call.",
  );
}
