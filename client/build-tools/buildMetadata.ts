export const BUILD_METADATA_FILE_NAME = "CodemagicPatchBuild.json";
export const BUILD_METADATA_SCHEMA_VERSION = 1;
/** Maximum timestamp supported by JavaScript Date. */
export const BUILD_METADATA_MAX_BUILD_TIME = 8_640_000_000_000_000;

export type BuildMetadataV1 = {
  schemaVersion: 1;
  /** Unix milliseconds at the last write. */
  buildTime: number;
  fingerprint: string | null;
  engine: string | null;
  embeddedPackageHash: string | null;
  embeddedFiles: string[] | null;
};

export type ReactNativePlatform = "ios" | "android";

/** Payload paths are relative to the React Native bundle root. */
export type ReactNativeLayout = {
  platform: ReactNativePlatform;
  bundleFileName: string;
  /** Directory whose regular files join the tree, or null when none does. */
  assetsDirectory: string | null;
};

export const REACT_NATIVE_LAYOUTS: Readonly<Record<ReactNativePlatform, ReactNativeLayout>> = {
  ios: { platform: "ios", bundleFileName: "main.jsbundle", assetsDirectory: "assets" },
  android: { platform: "android", bundleFileName: "index.android.bundle", assetsDirectory: null },
};

export type EmbeddedPair = {
  embeddedPackageHash: string;
  embeddedFiles: string[];
};

/** Only development builds served by Metro can omit the embedded bundle. */
export function buildReactNativeRecord(input: {
  buildTime: number;
  fingerprint: string;
  engine: string;
  embedded: EmbeddedPair | null;
}): BuildMetadataV1 {
  return {
    schemaVersion: 1,
    buildTime: input.buildTime,
    fingerprint: input.fingerprint,
    engine: input.engine,
    embeddedPackageHash: input.embedded?.embeddedPackageHash ?? null,
    embeddedFiles: input.embedded ? [...input.embedded.embeddedFiles] : null,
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
