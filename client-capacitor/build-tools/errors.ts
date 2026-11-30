// Ported from client/build-tools/errors.ts at a91334717c3e925095746946c6ce768bf36bb34a,
// without the codes of the fingerprint calculator, which Capacitor does not have, and
// of the Node.js floor, which the Capacitor CLI already enforces
// (specs/UPSTREAM-DIVERGENCE.md).
//
// Errors raised by the SDK build tools. Callers switch on `code`; the message is
// for humans.

export type BuildToolsErrorCode =
  /** The hook was run without what the Capacitor CLI gives a hook, or with a value it does not allow. */
  | 'INVALID_ARGUMENT'
  /** The web directory is missing, unreadable or not representable. */
  | 'INVALID_TREE'
  /** CodemagicPatchBuild.json could not be written, replaced or removed. */
  | 'WRITE_FAILED';

export class BuildToolsError extends Error {
  readonly code: BuildToolsErrorCode;

  constructor(code: BuildToolsErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'BuildToolsError';
    this.code = code;
  }
}

export function isBuildToolsError(error: unknown): error is BuildToolsError {
  return error instanceof BuildToolsError;
}
