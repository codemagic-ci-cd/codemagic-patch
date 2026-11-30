// `sdk-build-metadata` (specs/doctor/Spec.md › Capacitor discovery): whether the
// platform's web directory carries the build record the SDK's `capacitor:copy:after`
// hook writes (specs/build-metadata.md §5.3), and whether that file is one a reader
// will accept. The native build packages the web directory as it is, so this is what
// the next build embeds. The id is `cmpatch doctor`'s (cli/src/doctor/buildMetadata.ts),
// which asks the same question of a React Native project: will a build carry the
// record. Read only: doctor never runs the hook.

import { constants } from "node:fs";
import { lstat, open, readdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  BUILD_METADATA_FILE_NAME,
  BuildMetadataError,
  CAPACITOR_BUILD_METADATA_LAYOUTS,
  parseBuildMetadata,
} from "@codemagic/patch-shared/build-metadata";

import type { NativePlatform } from "../commands/doctor";
import { isRecord } from "../output";
import type { DiscoveryFinding } from "./discovery";
import { errorCode, parseSource, readDoctorSource } from "./sources";
import { SDK_PACKAGE } from "./webSources";

const CHECK_ID = "sdk-build-metadata";
/** The hook an SDK that writes the record declares in its own package.json. */
const COPY_HOOK = "capacitor:copy:after";
/** The opt-out of specs/build-metadata.md §1. */
const OPT_OUT = "CODEMAGIC_PATCH_SKIP_BUILD_FINGERPRINT";
/** The store-artifact reader's bound for the same file. */
const MAX_RECORD_BYTES = 8 * 1024 * 1024;

// Never follow a link that replaced the file after it was checked, and never wait on
// a FIFO. Windows defines neither flag; there the lstat check alone applies.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * The platform's web directory, where the SDK's writer puts the record
 * (client-capacitor/build-tools/hookTarget.ts, which follows the Capacitor CLI). An iOS
 * project from before Capacitor 3 keeps `public` next to the Xcode project; the CLI
 * tells the two apart by the `sourceTree` of the `public` reference, and so does this.
 *
 * A project file that is there and cannot be read within the diagnostic limits leaves
 * the layout unknown: the writer reads it without those limits, so the default
 * directory would be a guess.
 */
async function webDirectory(platform: NativePlatform, nativeRoot: string): Promise<{ directory: string } | { unreadable: string }> {
  if (platform === "android") return { directory: join(nativeRoot, "app", "src", "main", "assets", "public") };
  const project = await readDoctorSource(join(nativeRoot, "App", "App.xcodeproj", "project.pbxproj"));
  if (project.state !== "resolved" && project.state !== "missing") return { unreadable: project.source };
  const legacy = /path\s=\spublic[\s\S]+?sourceTree\s=\s([^;]+)/.exec(project.text ?? "")?.[1] === "SOURCE_ROOT";
  return { directory: legacy ? join(nativeRoot, "App", "public") : join(nativeRoot, "App", "App", "public") };
}

/**
 * Web directories of Android source sets other than `main`, for which the SDK writes no
 * record (specs/build-metadata.md §5.3 rule 6). Best effort: it only explains a record
 * that is missing, so a source set that cannot be inspected counts as having none.
 */
async function variantWebDirectories(nativeRoot: string): Promise<string[]> {
  const sourceSets = join(nativeRoot, "app", "src");
  const names = await readdir(sourceSets).catch(() => [] as string[]);
  const found: string[] = [];
  for (const name of names.filter((item) => item !== "main").sort()) {
    const directory = join(sourceSets, name, "assets", "public");
    if ((await stat(directory).catch(() => undefined))?.isDirectory()) found.push(directory);
  }
  return found;
}

function finding(
  status: DiscoveryFinding["status"],
  detail: string,
  sources: string[],
  reason?: string,
  advice?: string[],
): DiscoveryFinding {
  return { detail, id: CHECK_ID, sources, status, ...(reason ? { reason } : {}), ...(advice ? { advice } : {}) };
}

type SdkHook = { state: "declared" | "absent" | "unresolved" };

/** Whether the SDK this project resolves writes the record at all; never executes it. */
async function sdkHook(root: string): Promise<SdkHook> {
  let manifest: string;
  try {
    manifest = createRequire(join(root, "package.json")).resolve(`${SDK_PACKAGE}/package.json`);
  } catch {
    return { state: "unresolved" };
  }
  const doc = await parseSource(manifest, "json");
  if (doc.state !== "resolved" || !isRecord(doc.data)) return { state: "unresolved" };
  const scripts = doc.data.scripts;
  return { state: isRecord(scripts) && typeof scripts[COPY_HOOK] === "string" ? "declared" : "absent" };
}

type RecordBytes = { state: "missing" } | { state: "unreadable"; reason: string } | { bytes: Uint8Array; state: "read" };

/** A bounded read of a regular file, as `readDoctorSource` does it, with the reader's larger limit and the bytes kept. */
async function readRecord(file: string): Promise<RecordBytes> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const stats = await lstat(file);
    if (stats.isSymbolicLink() || !stats.isFile()) return { reason: "not_regular_file", state: "unreadable" };
    if (stats.size > MAX_RECORD_BYTES) return { reason: "size_limit", state: "unreadable" };
    handle = await open(file, OPEN_FLAGS);
    const buffer = Buffer.alloc(MAX_RECORD_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_RECORD_BYTES) return { reason: "size_limit", state: "unreadable" };
    return { bytes: new Uint8Array(buffer.subarray(0, length)), state: "read" };
  } catch (error) {
    const code = errorCode(error);
    return code === "ENOENT" || code === "ENOTDIR" ? { state: "missing" } : { reason: "unreadable", state: "unreadable" };
  } finally {
    await handle?.close();
  }
}

/**
 * The finding for one platform, or none for an SDK that predates the record: the
 * upgrade is optional, as it is in `cmpatch doctor`.
 */
export async function buildRecordFinding(
  root: string,
  platform: NativePlatform,
  /** The native project directory, or undefined when the Capacitor config computes it. */
  nativeRoot: string | undefined,
  configSource: string,
): Promise<DiscoveryFinding | undefined> {
  const hook = await sdkHook(root);
  if (hook.state === "absent") return undefined;
  if (hook.state === "unresolved")
    return {
      ...finding(
        "skip",
        `${SDK_PACKAGE} could not be read from this project, so whether it writes a build record is unknown.`,
        [join(root, "package.json")],
        "unresolved",
      ),
      prerequisites: ["sdk-dependency"],
    };
  // A guessed directory could hold a record no build uses.
  if (nativeRoot === undefined)
    return finding(
      "skip",
      `The ${platform} project path is computed in the Capacitor config, so its web directory was not located.`,
      [configSource],
      "unresolved",
    );

  const located = await webDirectory(platform, nativeRoot);
  if ("unreadable" in located)
    return finding(
      "skip",
      "The Xcode project could not be read within the diagnostic limits, so the web directory was not located.",
      [located.unreadable],
      "unresolved",
    );
  const { directory } = located;
  const file = join(directory, BUILD_METADATA_FILE_NAME);
  const sync = `npx cap sync ${platform}`;

  // The record is judged by what it is, never by what the SDK would write now: the SDK
  // and this CLI are versioned apart. The project only explains a record that is missing.
  const record = await readRecord(file);
  if (record.state === "missing") {
    const variants = platform === "android" ? await variantWebDirectories(nativeRoot) : [];
    if (variants.length > 0)
      return finding(
        "warn",
        `The android web directory has no ${BUILD_METADATA_FILE_NAME}. Another source set adds web assets, so which files a build packages depends on its variant, and the SDK writes no record for such a project.`,
        [file, ...variants],
        "variant_web_assets",
        ["Keep web assets in app/src/main/assets/public only, which is where Capacitor copies them."],
      );
    // Only whether Capacitor copied a web build: the entry file's content and size do not matter.
    const entry = await lstat(join(directory, "index.html")).catch(() => undefined);
    if (!entry?.isFile())
      return finding(
        "skip",
        `The ${platform} project has no copied web build yet; the SDK writes ${BUILD_METADATA_FILE_NAME} when Capacitor copies one.`,
        [directory],
        "deferred",
        [`Build the web app, then run \`${sync}\` and doctor again.`],
      );
    return finding(
      "warn",
      `The ${platform} web directory has no ${BUILD_METADATA_FILE_NAME}: a build made now would not record which web build it embeds.`,
      [file],
      "missing_build_record",
      [
        `Run \`${sync}\`: the SDK writes the file after the copy step, and the command fails with the cause when it cannot.`,
        `In an Nx workspace, add \`"capacitor:copy:after"\` and \`"capacitor:sync:after"\` scripts that run \`npx codemagic-patch-build-metadata\` to the workspace root's package.json.`,
        `If ${OPT_OUT}=1 is set where the app is built, the file is left out on purpose.`,
      ],
    );
  }
  if (record.state === "unreadable")
    return finding("skip", `${BUILD_METADATA_FILE_NAME} could not be read.`, [file], record.reason, [
      `Run \`${sync}\` to write it again.`,
    ]);

  try {
    const parsed = parseBuildMetadata(record.bytes, CAPACITOR_BUILD_METADATA_LAYOUTS[platform]);
    const fileCount = parsed.embeddedFiles?.length ?? 0;
    return {
      ...finding(
        "pass",
        `The ${platform} web directory carries a build record of ${fileCount} file${fileCount === 1 ? "" : "s"}; the next native build embeds it. Whether it matches the files is not verified.`,
        [file],
      ),
      evidence: {
        buildTime: parsed.buildTime,
        embeddedFileCount: fileCount,
        embeddedPackageHash: parsed.embeddedPackageHash,
        sources: [file],
      },
    };
  } catch (error) {
    if (!(error instanceof BuildMetadataError)) throw error;
    return {
      ...finding(
        "fail",
        `${BUILD_METADATA_FILE_NAME} in the ${platform} web directory is malformed (${error.rule}): ${error.message}.`,
        [file],
        "malformed_build_record",
        [`Run \`${sync}\` to write it again; the SDK is the only writer of this file.`],
      ),
      evidence: { rule: error.rule, sources: [file] },
    };
  }
}
