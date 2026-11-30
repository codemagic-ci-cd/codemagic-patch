// Ported from client/build-tools/writer.ts at a91334717c3e925095746946c6ce768bf36bb34a.
// Writing, replacing and removing the file are the same. The record differs: no
// fingerprint is computed, and the tree is the platform's web directory. An
// earlier `buildTime` is also looked for in a copy of the last record outside the
// web directory, because the Capacitor CLI empties that directory before every
// copy (specs/UPSTREAM-DIVERGENCE.md).
//
// The Capacitor build-metadata writer (specs/build-metadata.md §5.1, §5.3). It
// computes the record for one platform and owns CodemagicPatchBuild.json at the
// root of that platform's web directory. That one file is the only thing it
// writes, replaces or removes; the web assets it reads are never changed.

import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  BUILD_METADATA_FILE_NAME,
  BUILD_METADATA_MAX_BUILD_TIME,
  buildCapacitorRecord,
  serializeBuildMetadata,
  WEB_ENTRY_FILE,
  type BuildMetadataV1,
  type CapacitorPlatform,
} from './buildMetadata';
import { BuildToolsError } from './errors';
import { collectWebTree } from './webTree';

export const SKIP_BUILD_FINGERPRINT_ENV = 'CODEMAGIC_PATCH_SKIP_BUILD_FINGERPRINT';

export type WriteInput = {
  platform: CapacitorPlatform;
  /** The platform's web directory, which the Capacitor CLI has just filled. */
  webDirectory: string;
  /** The app's `webDir`, checked for the reserved file name; undefined skips the check. */
  sourceWebDirectory?: string;
  /** Whether the Capacitor config sets `server.url` (spec §5.3 rule 5). */
  usesDevServer: boolean;
  /** Android: `<android>/app/src`, inspected for web directories of other source sets (spec §5.3 rule 6). */
  androidSourceSetsDirectory?: string;
  /**
   * Where a copy of the last written record is kept, outside the web directory
   * and outside anything a build packages. A run that finds no record in the
   * web directory takes the earlier `buildTime` from it when the tree is the
   * same. Undefined keeps no copy.
   */
  lastRecordFile?: string;
  /** Clock for `buildTime`, in Unix milliseconds; defaults to `Date.now`. */
  now?: () => number;
};

export type WriteResult =
  /**
   * `restored`: the web directory had no record and the tree is the one of the
   * last record, which was written back with its `buildTime`. `lastRecordFailure`
   * is why the copy of a new record could not be kept; the record itself is written.
   */
  | { outcome: 'written' | 'restored' | 'unchanged'; embeddedFileCount: number; lastRecordFailure?: string }
  /** The web directory has no entry file and the app loads from a development server. */
  | { outcome: 'dev-server' }
  /** Other Android source sets add web assets, so the packaged tree depends on the variant. */
  | { outcome: 'variant-assets'; directories: string[] };

/** Only the exact value `1` opts out (§5.1 rule 5). */
export function isBuildMetadataOptedOut(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[SKIP_BUILD_FINGERPRINT_ENV] === '1';
}

/** Where the record of a web directory lives: at its root (§2). */
export function buildMetadataPath(webDirectory: string): string {
  return path.join(webDirectory, BUILD_METADATA_FILE_NAME);
}

function causeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readExisting(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return null;
    throw new BuildToolsError('WRITE_FAILED', `cannot read ${file}: ${causeMessage(error)}`, { cause: error });
  }
}

/**
 * The `buildTime` of a record this writer wrote, read without the shared
 * parser. Null when the file has no valid one or cannot be read as JSON; the
 * caller's byte comparison decides whether the rest matches.
 */
function existingBuildTime(bytes: Buffer): number | null {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    const buildTime = (value as { buildTime?: unknown } | null)?.buildTime;
    if (!Number.isSafeInteger(buildTime)) return null;
    const time = buildTime as number;
    return time > 0 && time <= BUILD_METADATA_MAX_BUILD_TIME ? time : null;
  } catch {
    return null;
  }
}

function serializedBytes(record: BuildMetadataV1): Buffer {
  return Buffer.from(serializeBuildMetadata(record), 'utf8');
}

/** Replaces `file` atomically: a temporary file in the same directory, then rename. */
function replaceFile(file: string, bytes: Buffer): void {
  const directory = path.dirname(file);
  const temporary = path.join(
    directory,
    `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`,
  );
  try {
    writeFileSync(temporary, bytes, { flag: 'wx' });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new BuildToolsError('WRITE_FAILED', `cannot write ${file}: ${causeMessage(error)}`, { cause: error });
  }
}

/** Whether `bytes` is the record `recordAt` gives, at a valid `buildTime` of its own. */
function holdsRecord(bytes: Buffer | null, recordAt: (buildTime: number) => BuildMetadataV1): bytes is Buffer {
  const keptTime = bytes === null ? null : existingBuildTime(bytes);
  return bytes !== null && keptTime !== null && bytes.equals(serializedBytes(recordAt(keptTime)));
}

/** The copy of the last record, or null when there is none that can be read: it only ever saves a time. */
function readLastRecord(file: string | undefined): Buffer | null {
  if (file === undefined) return null;
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}

/** Keeps a copy of the record just written. Returns the cause when it cannot. */
function keepLastRecord(file: string | undefined, bytes: Buffer): string | undefined {
  if (file === undefined) return undefined;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    replaceFile(file, bytes);
    return undefined;
  } catch (error) {
    return causeMessage(error);
  }
}

/**
 * Writes the record unless the file already holds it with a valid `buildTime`,
 * which is then kept (§5.1 rules 2 and 3). The Capacitor CLI removes the web
 * directory before a copy, so a missing file is not a first build: when the
 * last record written for this platform is the one computed now, the web build
 * is the same and that record goes back as it was, `buildTime` included.
 */
function writeRecordIfChanged(
  file: string,
  lastRecordFile: string | undefined,
  recordAt: (buildTime: number) => BuildMetadataV1,
  now: () => number,
): { outcome: 'written' | 'restored' | 'unchanged'; lastRecordFailure?: string } {
  const existing = readExisting(file);
  if (holdsRecord(existing, recordAt)) {
    // The run that wrote this record may not have been able to keep its copy.
    const kept = readLastRecord(lastRecordFile)?.equals(existing) === true;
    const lastRecordFailure = kept ? undefined : keepLastRecord(lastRecordFile, existing);
    return { outcome: 'unchanged', ...(lastRecordFailure === undefined ? {} : { lastRecordFailure }) };
  }
  const last = existing === null ? readLastRecord(lastRecordFile) : null;
  if (holdsRecord(last, recordAt)) {
    replaceFile(file, last);
    return { outcome: 'restored' };
  }
  const bytes = serializedBytes(recordAt(now()));
  replaceFile(file, bytes);
  const lastRecordFailure = keepLastRecord(lastRecordFile, bytes);
  return { outcome: 'written', ...(lastRecordFailure === undefined ? {} : { lastRecordFailure }) };
}

/**
 * Removes the metadata file. Returns false when there was none. A directory at
 * that path is an error, never removed.
 */
export function removeBuildMetadata(file: string): boolean {
  try {
    rmSync(file);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return false;
    throw new BuildToolsError('WRITE_FAILED', `cannot remove ${file}: ${causeMessage(error)}`, { cause: error });
  }
  return true;
}

/**
 * A file named like the record at the root of the app's `webDir` would reach
 * the web directory and be replaced there, so the name is reserved (§5.3 rule 3).
 */
function assertNameIsFree(sourceWebDirectory: string | undefined): void {
  if (sourceWebDirectory === undefined) return;
  const reserved = path.join(sourceWebDirectory, BUILD_METADATA_FILE_NAME);
  try {
    lstatSync(reserved);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return;
    throw new BuildToolsError('INVALID_TREE', `cannot read ${reserved}: ${causeMessage(error)}`, { cause: error });
  }
  throw new BuildToolsError(
    'INVALID_TREE',
    `${reserved} uses the name of the Codemagic Patch build record, which the SDK writes at the root of the web directory; rename or remove it`,
  );
}

/**
 * `<source set>/assets/public` for every source set but `main`. The Android
 * build packages those files with the main ones, and which source sets apply
 * depends on the variant being built, which a copy hook cannot know. A source
 * set that cannot be inspected is a failure, never taken as having none.
 */
function variantWebDirectories(sourceSetsDirectory: string | undefined): string[] {
  if (sourceSetsDirectory === undefined) return [];
  const isMissing = (error: unknown): boolean =>
    ['ENOENT', 'ENOTDIR'].includes((error as { code?: string }).code ?? '');
  let names: string[];
  try {
    names = readdirSync(sourceSetsDirectory);
  } catch (error) {
    if (isMissing(error)) return [];
    throw new BuildToolsError('INVALID_TREE', `cannot read ${sourceSetsDirectory}: ${causeMessage(error)}`, {
      cause: error,
    });
  }
  const found: string[] = [];
  for (const name of names) {
    if (name === 'main') continue;
    const directory = path.join(sourceSetsDirectory, name, 'assets', 'public');
    try {
      if (statSync(directory).isDirectory()) found.push(directory);
    } catch (error) {
      if (isMissing(error)) continue;
      throw new BuildToolsError('INVALID_TREE', `cannot read ${directory}: ${causeMessage(error)}`, { cause: error });
    }
  }
  return found.sort();
}

/**
 * Computes and writes the record for one platform. Throws `BuildToolsError`
 * and leaves removing an earlier file to the caller.
 */
export function writeBuildMetadata(input: WriteInput): WriteResult {
  const output = buildMetadataPath(input.webDirectory);
  assertNameIsFree(input.sourceWebDirectory);

  const variantDirectories = variantWebDirectories(input.androidSourceSetsDirectory);
  if (variantDirectories.length > 0) {
    return { outcome: 'variant-assets', directories: variantDirectories };
  }

  const tree = collectWebTree(input.platform, input.webDirectory);
  if (tree === null || !tree.hasWebEntry) {
    if (input.usesDevServer) {
      return { outcome: 'dev-server' };
    }
    throw new BuildToolsError(
      'INVALID_TREE',
      tree === null
        ? `the web directory does not exist: ${input.webDirectory}`
        : `the web directory has no ${WEB_ENTRY_FILE} at its root: ${tree.inputDirectory}`,
    );
  }

  const embedded = { embeddedPackageHash: tree.embeddedPackageHash, embeddedFiles: tree.embeddedFiles };
  const recordAt = (buildTime: number) => buildCapacitorRecord({ buildTime, embedded });
  const written = writeRecordIfChanged(output, input.lastRecordFile, recordAt, input.now ?? Date.now);
  return { ...written, embeddedFileCount: embedded.embeddedFiles.length };
}
