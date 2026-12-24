// Adapted from a91334717c3e925095746946c6ce768bf36bb34a client/build-tools/buildMetadata.ts.
// Capacitor records omit the native fingerprint and fixed bundle filename.

export const BUILD_METADATA_FILE_NAME = 'CodemagicPatchBuild.json';
/** Maximum timestamp supported by JavaScript Date. */
export const BUILD_METADATA_MAX_BUILD_TIME = 8_640_000_000_000_000;
export const WEB_ENTRY_FILE = 'index.html';

export type BuildMetadataV1 = {
  schemaVersion: 1;
  /** Unix milliseconds at the last write. */
  buildTime: number;
  /** Capacitor has no fingerprint definition. */
  fingerprint: null;
  engine: null;
  embeddedPackageHash: string;
  embeddedFiles: string[];
};

export type CapacitorPlatform = 'ios' | 'android';

export type EmbeddedPair = {
  embeddedPackageHash: string;
  embeddedFiles: string[];
};

export function buildCapacitorRecord(input: { buildTime: number; embedded: EmbeddedPair }): BuildMetadataV1 {
  return {
    schemaVersion: 1,
    buildTime: input.buildTime,
    fingerprint: null,
    engine: null,
    embeddedPackageHash: input.embedded.embeddedPackageHash,
    embeddedFiles: [...input.embedded.embeddedFiles],
  };
}

/**
 * Deterministic serialization: fixed member order (`buildTime` second, so a
 * streaming reader finds it early), two-space indentation, a trailing newline.
 * Encode the result as UTF-8 without a byte-order mark. Equal records always
 * give byte-equal output, which is what lets the writer skip a rewrite when
 * nothing changed.
 */
export function serializeBuildMetadata(record: BuildMetadataV1): string {
  const ordered = {
    schemaVersion: record.schemaVersion,
    buildTime: record.buildTime,
    fingerprint: record.fingerprint,
    engine: record.engine,
    embeddedPackageHash: record.embeddedPackageHash,
    embeddedFiles: record.embeddedFiles,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
