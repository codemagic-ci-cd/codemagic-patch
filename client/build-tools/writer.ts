// The React Native build-metadata writer (specs/build-metadata.md §5.1, §5.2).
// It computes the record for one build and owns CodemagicPatchBuild.json at
// the path the build integration passes. That one file is the only thing it
// writes, replaces or removes; the bundle files it reads are never changed.

import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

import {
  BUILD_METADATA_MAX_BUILD_TIME,
  buildReactNativeRecord,
  REACT_NATIVE_LAYOUTS,
  serializeBuildMetadata,
  type BuildMetadataV1,
  type EmbeddedPair,
  type ReactNativePlatform,
} from "./buildMetadata";
import { computeNativeFingerprint } from "./calculator";
import { collectEmbeddedTree } from "./embeddedTree";
import { BuildToolsError } from "./errors";

export const SKIP_BUILD_FINGERPRINT_ENV = "CODEMAGIC_PATCH_SKIP_BUILD_FINGERPRINT";

export type BundleMode = "embedded" | "metro";

export type WriteInput = {
  platform: ReactNativePlatform;
  appRoot: string;
  /** The bundle file name the integration resolved; undefined means the default. */
  bundleName?: string;
  /** Absolute path of the metadata file. */
  output: string;
  /** Clock for `buildTime`, in Unix milliseconds; defaults to `Date.now`. */
  now?: () => number;
} & (
  | { bundleMode: "embedded"; bundleInputDir: string }
  | { bundleMode: "metro"; bundleInputDir?: string }
);

export type WriteResult = {
  /** False when the file already held this build's record and was left alone. */
  written: boolean;
  fingerprintMs: number;
  /** Null in metro mode, where nothing is hashed. */
  embeddedMs: number | null;
  embeddedFileCount: number | null;
  /** Metro mode only: bundle files found at the known locations, untouched. */
  leftovers: string[];
};

/** Only the exact value `1` opts out (§5.1 rule 5). */
export function isBuildMetadataOptedOut(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[SKIP_BUILD_FINGERPRINT_ENV] === "1";
}

function causeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function elapsedMs(started: number): number {
  return Math.round(performance.now() - started);
}

function assertSupportedBundleName(platform: ReactNativePlatform, bundleName: string | undefined): void {
  const expected = REACT_NATIVE_LAYOUTS[platform].bundleFileName;
  if (bundleName !== undefined && bundleName !== expected) {
    throw new BuildToolsError(
      "UNSUPPORTED_BUNDLE_NAME",
      `bundle name ${JSON.stringify(bundleName)} is not supported on ${platform}; only ${expected} is. Remove the custom ${platform === "ios" ? "BUNDLE_NAME" : "bundleAssetName"}.`,
    );
  }
}

/**
 * Default-named bundle files at the input directory and at the directory that
 * holds the metadata file (the final product on iOS). Only checked for
 * presence, never opened. An `assets` directory alone is not reported: a host
 * app may ship its own, and without a bundle it is no baseline.
 */
function findLeftoverBundleFiles(
  platform: ReactNativePlatform,
  directories: readonly (string | undefined)[],
): string[] {
  const bundleFileName = REACT_NATIVE_LAYOUTS[platform].bundleFileName;
  const seen = new Set<string>();
  const found: string[] = [];
  for (const directory of directories) {
    if (directory === undefined) continue;
    let real: string;
    try {
      real = realpathSync(directory);
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    const candidate = path.join(directory, bundleFileName);
    try {
      lstatSync(candidate);
      found.push(candidate);
    } catch {
      // Absent.
    }
  }
  return found;
}

function readExisting(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw new BuildToolsError("WRITE_FAILED", `cannot read ${file}: ${causeMessage(error)}`, { cause: error });
  }
}

/**
 * The `buildTime` of a record this writer wrote, read without the shared
 * parser. Null when the file has no valid one or cannot be read as JSON; the
 * caller's byte comparison decides whether the rest matches.
 */
function existingBuildTime(bytes: Buffer): number | null {
  try {
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    const buildTime = (value as { buildTime?: unknown } | null)?.buildTime;
    if (!Number.isSafeInteger(buildTime)) return null;
    const time = buildTime as number;
    return time > 0 && time <= BUILD_METADATA_MAX_BUILD_TIME ? time : null;
  } catch {
    return null;
  }
}

/**
 * Writes the record unless the file already holds it with a valid `buildTime`,
 * which is then kept (§5.1 rules 2 and 3). Returns whether it wrote.
 */
function writeRecordIfChanged(
  file: string,
  recordAt: (buildTime: number) => BuildMetadataV1,
  now: () => number,
): boolean {
  const existing = readExisting(file);
  const keptTime = existing === null ? null : existingBuildTime(existing);
  if (keptTime !== null && existing!.equals(serializedBytes(recordAt(keptTime)))) {
    return false;
  }
  replaceFile(file, serializedBytes(recordAt(now())));
  return true;
}

function serializedBytes(record: BuildMetadataV1): Buffer {
  return Buffer.from(serializeBuildMetadata(record), "utf8");
}

/** Replaces `file` atomically: a temporary file in the same directory, then rename. */
function replaceFile(file: string, bytes: Buffer): void {
  const directory = path.dirname(file);
  const temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(temporary, bytes, { flag: "wx" });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new BuildToolsError("WRITE_FAILED", `cannot write ${file}: ${causeMessage(error)}`, { cause: error });
  }
}

/**
 * Removes the metadata file. Returns false when there was none. A directory at
 * that path is an error, never removed.
 */
export function removeBuildMetadata(file: string): boolean {
  try {
    rmSync(file);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return false;
    throw new BuildToolsError("WRITE_FAILED", `cannot remove ${file}: ${causeMessage(error)}`, { cause: error });
  }
  return true;
}

/**
 * Computes and writes the record for one build. Throws `BuildToolsError` and
 * leaves removing the earlier file to the caller, which also handles usage
 * errors the same way.
 */
export async function writeBuildMetadata(input: WriteInput): Promise<WriteResult> {
  const { platform } = input;
  // Checked in both modes: an unsupported name is never "no bundle" (§5.2 rule 6).
  assertSupportedBundleName(platform, input.bundleName);

  let embedded: EmbeddedPair | null = null;
  let embeddedMs: number | null = null;
  let leftovers: string[] = [];
  if (input.bundleMode === "embedded") {
    const started = performance.now();
    const tree = collectEmbeddedTree(platform, input.bundleInputDir);
    embedded = { embeddedPackageHash: tree.embeddedPackageHash, embeddedFiles: tree.embeddedFiles };
    embeddedMs = elapsedMs(started);
  } else {
    leftovers = findLeftoverBundleFiles(platform, [input.bundleInputDir, path.dirname(input.output)]);
  }

  const started = performance.now();
  const { fingerprint, engine } = await computeNativeFingerprint({ appRoot: input.appRoot, platform });
  const fingerprintMs = elapsedMs(started);

  const recordAt = (buildTime: number) => buildReactNativeRecord({ buildTime, fingerprint, engine, embedded });
  const written = writeRecordIfChanged(input.output, recordAt, input.now ?? Date.now);
  return {
    written,
    fingerprintMs,
    embeddedMs,
    embeddedFileCount: embedded?.embeddedFiles.length ?? null,
    leftovers,
  };
}
