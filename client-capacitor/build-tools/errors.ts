// Adapted from a91334717c3e925095746946c6ce768bf36bb34a client/build-tools/errors.ts.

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
