// Ported from cli/src/targetBinaryVersion.ts (0.4.0). Capacitor releases always require an
// explicit binary version.

import { ValidationError } from "./errors";

const BINARY_VERSION_MAX_LENGTH = 128;
const PATH_SAFE_BINARY_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;

export function isPathSafeBinaryVersion(value: string): boolean {
  return (
    value.length <= BINARY_VERSION_MAX_LENGTH &&
    PATH_SAFE_BINARY_VERSION_PATTERN.test(value)
  );
}

// Wildcard/dynamic-version segments that are path-safe but match no exact
// version: npm-style `x`/`X`, Gradle's dynamic `+`, and `*`.
const WILDCARD_VERSION_SEGMENTS = new Set(["x", "X", "*", "+"]);

/**
 * The server matches versions exactly. Even path-safe patterns like `1.2.x` and tags like
 * `latest` would silently reach no devices.
 */
export function assertExplicitBinaryVersion(value: string): void {
  if (!isExplicitBinaryVersion(value)) {
    throw new ValidationError(
      "--target-binary-version must be an exact version like 1.2.0, " +
        `not a range or wildcard (got "${value}").`,
    );
  }
}

export function isExplicitBinaryVersion(value: string): boolean {
  return (
    isPathSafeBinaryVersion(value) &&
    // A real binary version always carries a digit; reject digit-less tags
    // ("latest") and unresolved identifiers that would match zero devices.
    /[0-9]/u.test(value) &&
    !value.split(".").some((segment) => WILDCARD_VERSION_SEGMENTS.has(segment))
  );
}
