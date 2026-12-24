// Adapted from a91334717c3e925095746946c6ce768bf36bb34a client/build-tools/embeddedTree.ts.
// Derive both the hash and file list from the assets the native build actually packages.

import { createHash } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

import { BUILD_METADATA_FILE_NAME, WEB_ENTRY_FILE, type CapacitorPlatform, type EmbeddedPair } from './buildMetadata';
import { BuildToolsError } from './errors';
import {
  compareUtf8,
  computePackageHashV1,
  isIgnoredPackagePath,
  sha256Hex,
  sortByUtf8,
  type PackageHashEntry,
} from './packageHash';

// `ignoreBOM` keeps a leading U+FEFF in a file name: it is part of the name,
// as the CLI and server record it, not a byte-order mark to strip.
const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Bytes read per `readSync` while hashing a file. */
const READ_BUFFER_SIZE = 64 * 1024;

// Open flags for hashing an entry: never follow a symlink that replaced the
// entry after the walk classified it, and never block on a FIFO. Windows
// defines neither flag; there the `fstat` check alone applies.
const OPEN_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

/** The directory walk alone cannot guarantee that paths fit the bundle archive. */
const MAX_PATH_BYTES = 512;
const MAX_SEGMENT_BYTES = 255;

/** Names Xcode's folder copy skips; it skips `.DS_Store` too, which the hash contract ignores. */
const IOS_LEFT_OUT_NAMES = new Set(['CVS', '.svn', '.git', '.hg']);

/**
 * The names in the `ignoreAssetsPattern` of the Capacitor Android template that
 * its `.*` entry does not already cover, in lower case.
 */
const ANDROID_LEFT_OUT_NAMES = new Set(['cvs', 'thumbs.db', 'picasa.ini']);

const GZIP_EXTENSION = '.gz';

function treeError(message: string, cause?: unknown): never {
  throw new BuildToolsError('INVALID_TREE', message, cause === undefined ? undefined : { cause });
}

function causeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether the native build leaves an entry of this name out of the app
 * (§4.2 rule 4). The name is one path segment; a directory that matches takes
 * everything below it with it.
 */
function isLeftOutByPackaging(platform: CapacitorPlatform, name: string): boolean {
  if (platform === 'ios') {
    return IOS_LEFT_OUT_NAMES.has(name);
  }
  // The Android build matches these names without regard to case.
  const lower = name.toLowerCase();
  return lower.startsWith('.') || lower.endsWith('~') || lower.endsWith('.scc') || ANDROID_LEFT_OUT_NAMES.has(lower);
}

function lstatOrNull(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') {
      return null;
    }
    return treeError(`cannot read ${target}: ${causeMessage(error)}`, error);
  }
}

/** Reject invalid UTF-8 before decoding can silently replace bytes in a filename. */
function readNames(directory: string): string[] {
  let raw: Buffer[];
  try {
    raw = readdirSync(directory, { encoding: 'buffer' });
  } catch (error) {
    return treeError(`cannot read directory ${directory}: ${causeMessage(error)}`, error);
  }
  return raw.map((bytes) => {
    try {
      return utf8Decoder.decode(bytes);
    } catch {
      return treeError(`file name is not valid UTF-8 in ${directory}: ${bytes.toString('hex')} (hex)`);
    }
  });
}

function assertRepresentableName(name: string, absolutePath: string): void {
  if (name.includes('\\')) {
    treeError(`file name contains a backslash, which cannot be recorded: ${absolutePath}`);
  }
  if (name.includes('\u0000')) {
    treeError(`file name contains U+0000: ${JSON.stringify(absolutePath)}`);
  }
}

/** Opens a regular file without following a symlink; the caller closes the descriptor. */
function openRegularFile(absolutePath: string): number {
  let fd: number;
  try {
    fd = openSync(absolutePath, OPEN_FLAGS);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ELOOP') {
      return treeError(`symlink in the web directory is not supported: ${absolutePath}`, error);
    }
    return treeError(`cannot read ${absolutePath}: ${causeMessage(error)}`, error);
  }
  let stat: Stats;
  try {
    stat = fstatSync(fd);
  } catch (error) {
    closeSync(fd);
    return treeError(`cannot read ${absolutePath}: ${causeMessage(error)}`, error);
  }
  if (!stat.isFile()) {
    closeSync(fd);
    return treeError(`special file in the web directory is not supported: ${absolutePath}`);
  }
  return fd;
}

/**
 * Hashes the regular file at `absolutePath` from one descriptor, in fixed-size
 * blocks. What is hashed is what was checked, and a file of any size is hashed
 * without holding it in memory.
 */
function fileDigest(absolutePath: string): string {
  const fd = openRegularFile(absolutePath);
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(READ_BUFFER_SIZE);
    for (;;) {
      let bytesRead: number;
      try {
        bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      } catch (error) {
        return treeError(`cannot read ${absolutePath}: ${causeMessage(error)}`, error);
      }
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

/**
 * Android stores decompressed bytes for .gz assets. Hash those bytes and reject invalid
 * streams as the build does.
 */
function decompressedDigest(absolutePath: string): string {
  const fd = openRegularFile(absolutePath);
  let compressed: Buffer;
  try {
    compressed = readFileSync(fd);
  } catch (error) {
    return treeError(`cannot read ${absolutePath}: ${causeMessage(error)}`, error);
  } finally {
    closeSync(fd);
  }
  try {
    return sha256Hex(gunzipSync(compressed));
  } catch (error) {
    return treeError(
      `${absolutePath} ends in .gz and is not a gzip stream (${causeMessage(error)}); the Android build decompresses every .gz asset and fails on this one`,
      error,
    );
  }
}

function assertWithinPathLimits(relativePath: string): void {
  const bytes = Buffer.byteLength(relativePath, 'utf8');
  if (bytes > MAX_PATH_BYTES) {
    treeError(`path is ${bytes} bytes, over the ${MAX_PATH_BYTES}-byte limit: ${relativePath}`);
  }
  for (const segment of relativePath.split('/')) {
    const segmentBytes = Buffer.byteLength(segment, 'utf8');
    if (segmentBytes > MAX_SEGMENT_BYTES) {
      treeError(`path has a ${segmentBytes}-byte segment, over the ${MAX_SEGMENT_BYTES}-byte limit: ${relativePath}`);
    }
  }
}

export type WebTree = EmbeddedPair & {
  /** The resolved web directory the tree was read from. */
  inputDirectory: string;
  /** Whether the tree has the file the WebView loads first, at its root. */
  hasWebEntry: boolean;
};

/**
 * Resolve a symlink at the root but reject symlinks within the tree. Only the root metadata
 * file is reserved.
 */
export function collectWebTree(platform: CapacitorPlatform, webDirectory: string): WebTree | null {
  let root: string;
  try {
    root = realpathSync(path.resolve(webDirectory));
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') {
      return null;
    }
    return treeError(`web directory cannot be resolved: ${webDirectory}: ${causeMessage(error)}`, error);
  }
  const rootStat = lstatOrNull(root);
  if (rootStat === null || !rootStat.isDirectory()) {
    treeError(`web directory is not a directory: ${root}`);
  }

  const entries: PackageHashEntry[] = [];
  /** Path in the app -> the file it comes from, to name both sides of a collision. */
  const sources = new Map<string, string>();

  const addEntry = (relativePath: string, absolutePath: string, sha256: string): void => {
    const earlier = sources.get(relativePath);
    if (earlier !== undefined) {
      treeError(
        `${earlier} and ${absolutePath} are both packaged as ${relativePath}: the Android build stores a .gz asset decompressed, under the name without that extension`,
      );
    }
    sources.set(relativePath, absolutePath);
    assertWithinPathLimits(relativePath);
    entries.push({ path: relativePath, sha256 });
  };

  const visit = (relativeDir: string): void => {
    const absoluteDir = relativeDir === '' ? root : path.join(root, ...relativeDir.split('/'));
    for (const name of sortByUtf8(readNames(absoluteDir))) {
      const relativePath = relativeDir === '' ? name : `${relativeDir}/${name}`;
      const absolutePath = path.join(absoluteDir, name);
      assertRepresentableName(name, absolutePath);

      const stat = lstatOrNull(absolutePath);
      if (stat === null) {
        treeError(`entry disappeared while reading the tree: ${absolutePath}`);
      }
      if (stat.isSymbolicLink()) {
        treeError(`symlink in the web directory is not supported: ${absolutePath}`);
      }
      if (!stat.isDirectory() && !stat.isFile()) {
        treeError(`special file in the web directory is not supported: ${absolutePath}`);
      }
      // A top-level `__MACOSX`, a `.DS_Store` at any depth, or a name packaging
      // leaves out: a directory is not walked, a file is not an entry.
      if (isIgnoredPackagePath(relativePath) || isLeftOutByPackaging(platform, name)) {
        continue;
      }
      if (stat.isDirectory()) {
        visit(relativePath);
        continue;
      }
      if (relativePath === BUILD_METADATA_FILE_NAME) {
        continue;
      }
      if (platform === 'android' && name.toLowerCase().endsWith(GZIP_EXTENSION)) {
        const packagedPath = relativePath.slice(0, -GZIP_EXTENSION.length);
        if (packagedPath === BUILD_METADATA_FILE_NAME) {
          treeError(
            `${absolutePath} would be packaged as ${BUILD_METADATA_FILE_NAME}, which is the name of the Codemagic Patch build record; rename it`,
          );
        }
        // The shortened name can be one the hash contract ignores (`__MACOSX`).
        if (!isIgnoredPackagePath(packagedPath)) {
          addEntry(packagedPath, absolutePath, decompressedDigest(absolutePath));
        }
        continue;
      }
      addEntry(relativePath, absolutePath, fileDigest(absolutePath));
    }
  };

  visit('');

  return {
    embeddedPackageHash: computePackageHashV1(entries),
    embeddedFiles: entries.map((entry) => entry.path).sort(compareUtf8),
    hasWebEntry: sources.has(WEB_ENTRY_FILE),
    inputDirectory: root,
  };
}
