// Store-artifact reader — specs/build-metadata.md §7. Opens an `.xcarchive`
// directory, `.ipa`, `.apk` or `.aab`, selects the application, reads the
// binary version and the build-metadata file at the selected framework's
// layout, and runs the shared parser; on request it also reads the embedded
// tree into memory (§7.6). Nothing is extracted to disk and no executable runs.

import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

import {
  BuildMetadataError,
  BUILD_METADATA_LAYOUTS,
  isIgnoredByPackageHash,
  isInsideLayout,
  parseBuildMetadata,
  type BuildMetadataFramework,
  type BuildMetadataLayout,
  type BuildMetadataV1,
} from "../buildMetadata";
import { describeValue } from "../describeValue";
import {
  readBinaryXmlManifest,
  readProtoXmlManifest,
  type ManifestVersionCode,
  type ManifestVersionName,
} from "./androidManifest";
import { ArtifactDecodeError, StoreArtifactError } from "./errors";
import { isPlistDictionary, parsePlist } from "./plist";
import { openZipArchive, type ZipArchive, type ZipDirectory, type ZipEntry } from "./zip";

export type StoreArtifactPlatform = "android" | "ios";
export type StoreArtifactKind = "aab" | "apk" | "ipa" | "xcarchive";

export type StoreArtifactMetadata = {
  platform: StoreArtifactPlatform;
  binaryVersion: string;
  /** `CFBundleVersion` on iOS, `android:versionCode` on Android; null when absent or unsupported. */
  buildNumber: string | null;
  metadataPresent: boolean;
  /** The record's `buildTime` (Unix milliseconds); null when it has none or there is no file. */
  buildTime: number | null;
  fingerprint: string | null;
  fingerprintEngine: string | null;
  embeddedPackageHash: string | null;
  embeddedFiles: string[] | null;
  /** SHA-256 of the exact artifact file; null for an `.xcarchive` directory. */
  sha256: string | null;
};

/** One file of the embedded tree: its path relative to the payload root and its bytes. */
export type EmbeddedTreeFile = { path: string; bytes: Uint8Array };

export type StoreArtifactWithEmbeddedTree = StoreArtifactMetadata & {
  /** Sorted by the UTF-8 bytes of the path; null when there is no record or its embedded pair is null. */
  embeddedTree: EmbeddedTreeFile[] | null;
};

/** Size limits for the files the reader decodes; anything larger is invalid. */
export const STORE_ARTIFACT_LIMITS = {
  buildMetadataBytes: 8 * 1024 * 1024,
  infoPlistBytes: 4 * 1024 * 1024,
  manifestBytes: 8 * 1024 * 1024,
  /** All files of the embedded tree together. A guard against a damaged artifact, not a product limit. */
  embeddedTreeBytes: 1024 * 1024 * 1024,
} as const;

/** How many paths a path-set mismatch names on each side. */
const MISMATCH_PATHS_SHOWN = 5;

const KIND_BY_EXTENSION: Readonly<Record<string, StoreArtifactKind>> = {
  ".aab": "aab",
  ".apk": "apk",
  ".ipa": "ipa",
  ".xcarchive": "xcarchive",
};

type MetadataOutcome = { record: BuildMetadataV1 | null };
type ArtifactContents = { metadata: StoreArtifactMetadata; tree: EmbeddedTreeFile[] | null };

export type StoreArtifactOptions = {
  /**
   * Which framework's layout to read (§7.1 rule 2): where the metadata file
   * is and what its `embeddedFiles` may list. React Native when omitted. The
   * reader never infers it from the artifact.
   */
  framework?: BuildMetadataFramework;
};

/**
 * Read a store artifact's binary version and build metadata. Resolves with
 * `metadataPresent: false` only when the metadata file is truly absent at the
 * layout's location; every other problem rejects with a StoreArtifactError.
 */
export async function readStoreArtifact(
  artifactPath: string,
  options: StoreArtifactOptions = {},
): Promise<StoreArtifactMetadata> {
  return (await openStoreArtifact(artifactPath, options, false)).metadata;
}

/**
 * `readStoreArtifact`, plus the embedded tree of a record with a non-null
 * embedded pair (§7.6): every file of the layout's tree, read from the
 * artifact. Rejects with `embedded-files-mismatch` when the extracted paths are
 * not exactly `embeddedFiles`. It does not hash the tree.
 */
export async function readStoreArtifactWithEmbeddedTree(
  artifactPath: string,
  options: StoreArtifactOptions = {},
): Promise<StoreArtifactWithEmbeddedTree> {
  const { metadata, tree } = await openStoreArtifact(artifactPath, options, true);
  if (tree !== null && metadata.embeddedFiles !== null) {
    assertSamePaths(artifactPath, tree, metadata.embeddedFiles);
  }
  return { ...metadata, embeddedTree: tree };
}

async function openStoreArtifact(
  artifactPath: string,
  options: StoreArtifactOptions,
  withTree: boolean,
): Promise<ArtifactContents> {
  const kind = KIND_BY_EXTENSION[path.extname(artifactPath).toLowerCase()];
  if (kind === undefined) {
    throw new StoreArtifactError(
      "unsupported-artifact-type",
      artifactPath,
      "unsupported artifact type; expected an .xcarchive directory or an .ipa, .apk or .aab file",
    );
  }
  const platform: StoreArtifactPlatform = kind === "apk" || kind === "aab" ? "android" : "ios";
  const layout = BUILD_METADATA_LAYOUTS[options.framework ?? "react-native"][platform];

  try {
    const stats = await stat(artifactPath);
    if (kind === "xcarchive" ? !stats.isDirectory() : !stats.isFile()) {
      throw new StoreArtifactError(
        "unsupported-artifact-type",
        artifactPath,
        kind === "xcarchive"
          ? "an .xcarchive must be a directory"
          : `an .${kind} must be a file`,
      );
    }

    if (kind === "xcarchive") {
      return await readXcarchive(artifactPath, layout, withTree);
    }
    return await readZipArtifact(artifactPath, kind, layout, withTree);
  } catch (error) {
    throw toStoreArtifactError(error, artifactPath);
  }
}

function assertSamePaths(artifactPath: string, tree: EmbeddedTreeFile[], embeddedFiles: string[]): void {
  const extracted = new Set(tree.map((file) => file.path));
  const recorded = new Set(embeddedFiles);
  const missing = embeddedFiles.filter((file) => !extracted.has(file));
  const extra = tree.map((file) => file.path).filter((file) => !recorded.has(file));
  if (missing.length === 0 && extra.length === 0) {
    return;
  }
  const sides = [
    missing.length > 0 ? `listed in embeddedFiles but not in the artifact: ${describePaths(missing)}` : null,
    extra.length > 0 ? `in the artifact but not in embeddedFiles: ${describePaths(extra)}` : null,
  ];
  throw new StoreArtifactError(
    "embedded-files-mismatch",
    artifactPath,
    `the embedded tree does not match embeddedFiles; ${sides.filter((side) => side !== null).join("; ")}`,
  );
}

function describePaths(paths: string[]): string {
  const shown = paths.slice(0, MISMATCH_PATHS_SHOWN).map((file) => describeValue(file, 600)).join(", ");
  return paths.length > MISMATCH_PATHS_SHOWN ? `${shown} and ${paths.length - MISMATCH_PATHS_SHOWN} more` : shown;
}

function toStoreArtifactError(error: unknown, artifactPath: string): unknown {
  if (error instanceof StoreArtifactError) {
    return error;
  }
  if (error instanceof BuildMetadataError) {
    return new StoreArtifactError(
      "malformed-build-metadata",
      artifactPath,
      `CodemagicPatchBuild.json is malformed (${error.rule}): ${error.message}`,
      error.rule,
    );
  }
  if (error instanceof ArtifactDecodeError) {
    return new StoreArtifactError("invalid-artifact", artifactPath, error.message);
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) {
    return new StoreArtifactError(
      "unreadable-artifact",
      artifactPath,
      code === "ENOENT" ? "no such file or directory" : `cannot be read (${code})`,
    );
  }
  // Everything thrown here happened while reading or decoding the artifact.
  // An error no decoder classified still ends in one of the codes; the
  // original is kept as `cause` so a reader defect stays diagnosable.
  return new StoreArtifactError(
    "invalid-artifact",
    artifactPath,
    `could not be decoded (${describeError(error)})`,
    undefined,
    error,
  );
}

function describeError(error: unknown): string {
  try {
    if (error instanceof Error) {
      const firstLine = String(error.message).split("\n")[0]?.trim() ?? "";
      return firstLine === "" ? error.name : `${error.name}: ${firstLine.slice(0, 200)}`;
    }
  } catch {
    // Fall through to the generic description.
  }
  return describeValue(error);
}

// ------------------------------------------------------------ zip formats ---

async function readZipArtifact(
  artifactPath: string,
  kind: "aab" | "apk" | "ipa",
  layout: BuildMetadataLayout,
  withTree: boolean,
): Promise<ArtifactContents> {
  const directory = await openZipArchive(artifactPath);
  try {
    let appRoot: string;
    let binaryVersion: string;
    let buildNumber: string | null;

    if (kind === "ipa") {
      appRoot = selectIpaApplication(directory, artifactPath);
      const infoPlist = requireZipFile(directory, `${appRoot}Info.plist`);
      const parsed = iosVersionInfo(
        parsePlist(await directory.read(infoPlist, STORE_ARTIFACT_LIMITS.infoPlistBytes)),
        artifactPath,
      );
      binaryVersion = parsed.binaryVersion;
      buildNumber = parsed.buildNumber;
    } else {
      appRoot = kind === "aab" ? "base/" : "";
      const manifestPath = kind === "aab" ? "base/manifest/AndroidManifest.xml" : "AndroidManifest.xml";
      const manifest = await directory.read(
        requireZipFile(directory, manifestPath),
        STORE_ARTIFACT_LIMITS.manifestBytes,
      );
      const parsed = kind === "aab" ? readProtoXmlManifest(manifest) : readBinaryXmlManifest(manifest);
      binaryVersion = androidVersion(parsed.versionName, artifactPath);
      buildNumber = androidBuildNumber(parsed.versionCode);
    }

    const { record } = await readZipMetadata(directory, `${appRoot}${layout.metadataPath}`, layout);
    const tree =
      withTree && record?.embeddedPackageHash != null
        ? await readZipTree(directory, `${appRoot}${layout.payloadRoot}`, layout)
        : null;
    const sha256 = await directory.sha256();
    return { metadata: result(kind === "ipa" ? "ios" : "android", binaryVersion, buildNumber, record, sha256), tree };
  } finally {
    await directory.close();
  }
}

/** Exactly one top-level `Payload/<name>.app/`; nested apps never count. */
function selectIpaApplication(directory: ZipDirectory, artifactPath: string): string {
  const apps = new Set<string>();
  for (const entry of directory.entries) {
    if (entry.name === null) {
      throw new ArtifactDecodeError("an entry name is not valid UTF-8");
    }
    const segments = entry.name.split("/");
    if (segments[0] === "Payload" && segments.length >= 3 && segments[1].endsWith(".app")) {
      apps.add(segments[1]);
    }
  }
  if (apps.size === 0) {
    throw new StoreArtifactError("application-not-found", artifactPath, "no application at Payload/*.app");
  }
  if (apps.size > 1) {
    throw new StoreArtifactError(
      "ambiguous-application",
      artifactPath,
      `more than one application under Payload/: ${[...apps].sort().join(", ")}`,
    );
  }
  return `Payload/${[...apps][0]}/`;
}

function requireZipFile(directory: ZipDirectory, name: string): ZipEntry {
  const entry = directory.byName.get(name);
  if (entry === undefined) {
    throw new ArtifactDecodeError(`${name} is missing`);
  }
  return requireRegularZipFile(entry, name);
}

/** §7.1 rule 5: only a regular file is read at a fixed path. */
function requireRegularZipFile(entry: ZipEntry, name: string): ZipEntry {
  switch (entry.kind) {
    case "file":
      return entry;
    case "symlink":
      throw new ArtifactDecodeError(`${name} is a symbolic link`);
    case "directory":
      throw new ArtifactDecodeError(`${name} is a directory`);
    case "special":
      throw new ArtifactDecodeError(`${name} is not a regular file`);
  }
}

async function readZipMetadata(
  directory: ZipArchive,
  metadataPath: string,
  layout: BuildMetadataLayout,
): Promise<MetadataOutcome> {
  const entry = directory.byName.get(metadataPath);
  const directoryPrefix = `${metadataPath}/`;
  if (entry === undefined) {
    const shadowed = directory.entries.some((candidate) => candidate.name?.startsWith(directoryPrefix));
    if (shadowed) {
      throw new ArtifactDecodeError(`${metadataPath} is a directory`);
    }
    return { record: null };
  }
  requireRegularZipFile(entry, metadataPath);
  const bytes = await directory.read(entry, STORE_ARTIFACT_LIMITS.buildMetadataBytes);
  return { record: parseBuildMetadata(bytes, layout) };
}

/**
 * The tree under `payloadRoot` (§7.6). Names are matched as decoded UTF-8; an
 * undecodable name under the payload root cannot be told apart from a tree file.
 */
async function readZipTree(
  directory: ZipArchive,
  payloadRoot: string,
  layout: BuildMetadataLayout,
): Promise<EmbeddedTreeFile[]> {
  // A zip names a directory with a trailing slash, so an entry at the payload
  // root or above it without one is a link, a file or a special entry there.
  const segments = payloadRoot.split("/").filter(Boolean);
  for (let depth = 1; depth <= segments.length; depth += 1) {
    const name = segments.slice(0, depth).join("/");
    const entry = directory.byName.get(name);
    if (entry !== undefined && entry.kind !== "directory") {
      throw new ArtifactDecodeError(`${name} is ${entry.kind === "symlink" ? "a symbolic link" : "not a directory"}`);
    }
  }

  const rootBytes = Buffer.from(payloadRoot, "utf8");
  const budget = treeBudget();
  const tree: EmbeddedTreeFile[] = [];
  for (const entry of directory.entries) {
    if (entry.name === null) {
      if (entry.entry.fileNameRaw.subarray(0, rootBytes.length).equals(rootBytes)) {
        throw new ArtifactDecodeError(`an entry name under ${payloadRoot} is not valid UTF-8`);
      }
      continue;
    }
    if (!entry.name.startsWith(payloadRoot) || entry.kind === "directory") {
      continue;
    }
    const relative = entry.name.slice(payloadRoot.length);
    if (isIgnoredByPackageHash(relative)) {
      continue;
    }
    const inTree = isInsideLayout(relative, layout);
    if (!inTree && !mayHoldTreePaths(relative, layout)) {
      continue;
    }
    requireRegularZipFile(entry, entry.name);
    if (!inTree) {
      continue;
    }
    budget.take(entry.entry.uncompressedSize);
    tree.push({ path: relative, bytes: await directory.read(entry, entry.entry.uncompressedSize) });
  }
  return sortTree(tree);
}

function treeBudget(): { take(bytes: number): void } {
  let remaining: number = STORE_ARTIFACT_LIMITS.embeddedTreeBytes;
  return {
    take(bytes) {
      remaining -= bytes;
      if (remaining < 0) {
        throw new ArtifactDecodeError(
          `the embedded tree is over the ${STORE_ARTIFACT_LIMITS.embeddedTreeBytes}-byte limit`,
        );
      }
    },
  };
}

function sortTree(tree: EmbeddedTreeFile[]): EmbeddedTreeFile[] {
  return tree.sort((left, right) => Buffer.compare(Buffer.from(left.path, "utf8"), Buffer.from(right.path, "utf8")));
}

// -------------------------------------------------------------- xcarchive ---

async function readXcarchive(
  archivePath: string,
  layout: BuildMetadataLayout,
  withTree: boolean,
): Promise<ArtifactContents> {
  const archiveReal = await realpath(archivePath);
  const appPath = await selectXcarchiveApplication(archivePath);

  const appReal = await realpath(appPath);
  if (!isWithin(archiveReal, appReal)) {
    throw new ArtifactDecodeError(`${path.relative(archivePath, appPath)} resolves outside the archive`);
  }

  const infoPlist = await readRegularFile(appReal, "Info.plist", STORE_ARTIFACT_LIMITS.infoPlistBytes);
  if (infoPlist === null) {
    throw new ArtifactDecodeError(`${path.relative(archivePath, appPath)}/Info.plist is missing`);
  }
  const { binaryVersion, buildNumber } = iosVersionInfo(parsePlist(infoPlist), archivePath);

  const metadata = await readRegularFile(appReal, layout.metadataPath, STORE_ARTIFACT_LIMITS.buildMetadataBytes);
  const record = metadata === null ? null : parseBuildMetadata(metadata, layout);
  const tree = withTree && record?.embeddedPackageHash != null ? await readDirectoryTree(appReal, layout) : null;
  return { metadata: result("ios", binaryVersion, buildNumber, record, null), tree };
}

/**
 * The tree under the layout's payload root inside the application directory
 * (§7.6). Only directories that can hold tree paths are walked; a symbolic
 * link or special entry where a tree path or one of its directories would be
 * is an error, never followed.
 */
async function readDirectoryTree(appReal: string, layout: BuildMetadataLayout): Promise<EmbeddedTreeFile[]> {
  const budget = treeBudget();
  const tree: EmbeddedTreeFile[] = [];
  const rootPath = path.join(appReal, ...layout.payloadRoot.split("/").filter(Boolean));
  if (layout.payloadRoot !== "") {
    const stats = await lstatOrNull(rootPath);
    if (stats === null) {
      return tree;
    }
    if (!stats.isDirectory()) {
      throw new ArtifactDecodeError(`${layout.payloadRoot} is ${describeEntry(stats)}`);
    }
  }

  const walk = async (relativeDirectory: string): Promise<void> => {
    const names = await readdir(path.join(rootPath, ...relativeDirectory.split("/").filter(Boolean)));
    for (const name of names) {
      const relative = relativeDirectory === "" ? name : `${relativeDirectory}/${name}`;
      if (isIgnoredByPackageHash(relative)) continue;
      const inTree = isInsideLayout(relative, layout);
      const holdsTree = mayHoldTreePaths(relative, layout);
      if (!inTree && !holdsTree) continue;
      const entryPath = `${layout.payloadRoot}${relative}`;
      const stats = await lstat(path.join(rootPath, ...relative.split("/")));
      if (stats.isDirectory()) {
        if (holdsTree) await walk(relative);
        continue;
      }
      if (!stats.isFile()) {
        throw new ArtifactDecodeError(`${entryPath} is ${describeEntry(stats)}`);
      }
      if (!inTree) continue;
      budget.take(stats.size);
      const bytes = await readRegularFile(appReal, entryPath, stats.size);
      if (bytes === null) {
        throw new ArtifactDecodeError(`${entryPath} disappeared while it was read`);
      }
      tree.push({ path: relative, bytes });
    }
  };
  await walk("");
  return sortTree(tree);
}

/**
 * Whether a directory at `relative` can contain a path the layout's tree
 * admits: it leads to an included path, or lies inside an included directory.
 */
function mayHoldTreePaths(relative: string, layout: BuildMetadataLayout): boolean {
  if (layout.includedPaths === "all") {
    return true;
  }
  const directory = `${relative}/`;
  return layout.includedPaths.some(
    (included) => included.startsWith(directory) || (included.endsWith("/") && directory.startsWith(included)),
  );
}

function describeEntry(stats: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }): string {
  if (stats.isSymbolicLink()) return "a symbolic link";
  if (stats.isDirectory()) return "a directory";
  return stats.isFile() ? "a regular file" : "not a regular file";
}

/**
 * `ApplicationProperties.ApplicationPath` from the archive's Info.plist when
 * present — it must name a top-level `Applications/<name>.app` — otherwise
 * the only `.app` directory under `Products/Applications/`.
 */
async function selectXcarchiveApplication(archivePath: string): Promise<string> {
  const productsPath = path.join(archivePath, "Products");
  const archiveInfo = await readRegularFile(archivePath, "Info.plist", STORE_ARTIFACT_LIMITS.infoPlistBytes);
  const properties = archiveInfo === null ? undefined : dictValue(parsePlist(archiveInfo), "ApplicationProperties");
  const declared = dictValue(properties, "ApplicationPath");

  if (declared !== undefined) {
    const segments = typeof declared === "string" ? declared.split("/") : [];
    const name = segments[1] ?? "";
    if (
      segments.length !== 2 ||
      segments[0] !== "Applications" ||
      !name.endsWith(".app") ||
      name === ".app" ||
      name.includes("\\")
    ) {
      throw new ArtifactDecodeError(
        `Info.plist ApplicationProperties.ApplicationPath ${describeValue(declared)} is not a top-level application of the archive`,
      );
    }
    const appPath = path.join(productsPath, "Applications", name);
    const stats = await lstatOrNull(appPath);
    if (stats === null || !stats.isDirectory()) {
      throw new StoreArtifactError(
        "application-not-found",
        archivePath,
        `Info.plist names Products/${declared}, which is not an application directory`,
      );
    }
    return appPath;
  }

  const applicationsPath = path.join(productsPath, "Applications");
  let names: string[];
  try {
    names = await readdir(applicationsPath);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT" || (error as { code?: unknown }).code === "ENOTDIR") {
      throw new StoreArtifactError("application-not-found", archivePath, "no Products/Applications directory");
    }
    throw error;
  }

  const apps: string[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".app")) continue;
    const stats = await lstat(path.join(applicationsPath, name));
    if (stats.isDirectory()) apps.push(name);
  }
  if (apps.length === 0) {
    throw new StoreArtifactError("application-not-found", archivePath, "no application under Products/Applications/");
  }
  if (apps.length > 1) {
    throw new StoreArtifactError(
      "ambiguous-application",
      archivePath,
      `more than one application under Products/Applications/ (${apps.join(", ")}) and no ApplicationProperties.ApplicationPath in Info.plist`,
    );
  }
  return path.join(applicationsPath, apps[0]);
}

/**
 * The bytes of a regular file at `relativePath` below `root`, or null when
 * nothing is there. A symlink, a directory or another special entry at that
 * path is an error, not absence; so is a path that resolves outside `root`.
 */
async function readRegularFile(
  root: string,
  relativePath: string,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const filePath = path.join(root, ...relativePath.split("/"));
  const stats = await lstatOrNull(filePath);
  if (stats === null) {
    return null;
  }
  if (!stats.isFile()) {
    throw new ArtifactDecodeError(`${relativePath} is ${describeEntry(stats)}`);
  }
  const rootReal = await realpath(root);
  if (!isWithin(rootReal, await realpath(filePath))) {
    throw new ArtifactDecodeError(`${relativePath} resolves outside the application`);
  }
  if (stats.size > maxBytes) {
    throw new ArtifactDecodeError(`${relativePath} is ${stats.size} bytes, over the ${maxBytes}-byte limit`);
  }
  return new Uint8Array(await readFile(filePath));
}

async function lstatOrNull(filePath: string) {
  try {
    return await lstat(filePath);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw error;
  }
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

// ---------------------------------------------------------------- shared ---

function dictValue(value: unknown, key: string): unknown {
  return isPlistDictionary(value) ? value[key] : undefined;
}

function iosVersionInfo(
  infoPlist: unknown,
  artifactPath: string,
): { binaryVersion: string; buildNumber: string | null } {
  if (!isPlistDictionary(infoPlist)) {
    throw new ArtifactDecodeError("the application's Info.plist is not a dictionary");
  }
  const version = infoPlist.CFBundleShortVersionString;
  if (version === undefined || version === "") {
    throw new StoreArtifactError(
      "missing-binary-version",
      artifactPath,
      `CFBundleShortVersionString is ${version === undefined ? "missing" : "empty"} in the application's Info.plist`,
    );
  }
  if (typeof version !== "string") {
    throw new StoreArtifactError(
      "unsupported-binary-version",
      artifactPath,
      "CFBundleShortVersionString in the application's Info.plist is not a string",
    );
  }
  const rawBuildNumber = infoPlist.CFBundleVersion;
  const buildNumber =
    typeof rawBuildNumber === "string" && rawBuildNumber !== "" ? rawBuildNumber : null;
  return { binaryVersion: version, buildNumber };
}

function androidBuildNumber(versionCode: ManifestVersionCode): string | null {
  return versionCode.kind === "integer" ? versionCode.value : null;
}

function androidVersion(versionName: ManifestVersionName, artifactPath: string): string {
  switch (versionName.kind) {
    case "literal":
      if (versionName.value === "") {
        throw new StoreArtifactError("missing-binary-version", artifactPath, "android:versionName is empty");
      }
      return versionName.value;
    case "missing":
      throw new StoreArtifactError(
        "missing-binary-version",
        artifactPath,
        "android:versionName is missing from the manifest",
      );
    case "reference":
      throw new StoreArtifactError(
        "unsupported-binary-version",
        artifactPath,
        "android:versionName is a resource reference; only a literal version string is supported",
      );
    case "not-a-string":
      throw new StoreArtifactError(
        "unsupported-binary-version",
        artifactPath,
        "android:versionName is not a literal string",
      );
  }
}

function result(
  platform: StoreArtifactPlatform,
  binaryVersion: string,
  buildNumber: string | null,
  record: BuildMetadataV1 | null,
  sha256: string | null,
): StoreArtifactMetadata {
  return {
    binaryVersion,
    buildNumber,
    buildTime: record?.buildTime ?? null,
    embeddedFiles: record?.embeddedFiles ?? null,
    embeddedPackageHash: record?.embeddedPackageHash ?? null,
    fingerprint: record?.fingerprint ?? null,
    fingerprintEngine: record?.engine ?? null,
    metadataPresent: record !== null,
    platform,
    sha256,
  };
}
