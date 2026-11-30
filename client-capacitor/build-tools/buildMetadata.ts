// Ported from client/build-tools/buildMetadata.ts at a91334717c3e925095746946c6ce768bf36bb34a.
// The Capacitor record has no fingerprint pair and no fixed bundle file name
// (specs/UPSTREAM-DIVERGENCE.md).
//
// BuildMetadataV1 (specs/build-metadata.md §3): the record the Capacitor writer
// emits and its deterministic serialization. Pure functions; nothing here
// touches the file system.
//
// The writer does not carry a copy of the parser. Its inputs are valid by
// construction (webTree.ts builds the list), and buildMetadata.test.ts writes the
// shared vectors byte for byte, which the shared parser's own test accepts.

export const BUILD_METADATA_FILE_NAME = 'CodemagicPatchBuild.json';
/** The last instant an ECMAScript date can hold (§3.1 rule 6). */
export const BUILD_METADATA_MAX_BUILD_TIME = 8_640_000_000_000_000;
/** The file a Capacitor WebView loads first; a tree without it is no baseline (§4.2 rule 6). */
export const WEB_ENTRY_FILE = 'index.html';

export type BuildMetadataV1 = {
  schemaVersion: 1;
  /** Unix milliseconds when the writer last wrote the record (§5.1 rule 3). */
  buildTime: number;
  /** Always null: Capacitor has no fingerprint definition (specs/adr/0005). */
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

/** The Capacitor writer's record (spec §5.3): a null fingerprint pair and the web tree. */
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
