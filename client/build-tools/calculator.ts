// Resolve the SDK's pinned fingerprint engine so builds and CLI releases use identical
// rules. Apply version normalization after the project hook except in strict mode.

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type {
  Config as EngineProjectConfig,
  Fingerprint,
  FingerprintSource,
  Options as EngineOptions,
} from "@expo/fingerprint";

import { BuildToolsError } from "./errors";
import { assertProjectConfigApplies } from "./projectConfig";
import { assertSupportedNode } from "./nodeVersion";
import { createVersionNormalizingHook, VERSION_NORMALIZATION_RULES_VERSION } from "./versionNormalization";

export const SDK_PACKAGE_NAME = "@codemagic/react-native-patch";
export const ENGINE_PACKAGE_NAME = "@expo/fingerprint";

/**
 * Bump this version when changes to ignore paths, root resolution, or sorting can change a
 * fingerprint. Version normalization is tracked separately.
 */
export const SDK_FINGERPRINT_RULES_VERSION = 1;

export type FingerprintPlatform = "ios" | "android";

export type NativeFingerprintResult = {
  /** The engine's digest, lowercase hex; its length follows `hashAlgorithm`. */
  fingerprint: string;
  /**
   * The engine's package name and exact resolved version, then the SDK's own
   * rule-set version (`SDK_FINGERPRINT_RULES_VERSION`), then the normalization
   * rule-set version when normalization was applied, for example
   * `@expo/fingerprint@0.21.9 codemagic-patch-rules@1 version-normalization@1`;
   * under `preset: 'strict'` `@expo/fingerprint@0.21.9 codemagic-patch-rules@1`.
   */
  engine: string;
  platform: FingerprintPlatform;
  /** The resolved app root the engine ran on. */
  appRoot: string;
  /** Whether Bare version normalization was applied (false under `preset: 'strict'`). */
  versionNormalization: boolean;
  /** The engine's sources, unchanged. Diagnostic only. */
  sources: FingerprintSource[];
};

type EngineModule = {
  createFingerprintAsync: (projectRoot: string, options?: EngineOptions) => Promise<Fingerprint>;
};

type EngineConfigModule = {
  loadConfigAsync: (projectRoot: string, silent?: boolean) => Promise<EngineProjectConfig | null>;
};

export type ResolvedEngine = {
  /** `<name>@<version>` as read from the resolved package.json. */
  engine: string;
  version: string;
  packageRoot: string;
  module: EngineModule;
  config: EngineConfigModule;
};

function causeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
}

/** The directory of this SDK's package.json, found by walking up from this file. */
export function findSdkRoot(fromDirectory: string = __dirname): string {
  let directory = fromDirectory;
  for (;;) {
    const candidate = path.join(directory, "package.json");
    try {
      if (readJson(candidate).name === SDK_PACKAGE_NAME) {
        return directory;
      }
    } catch {
      // Not a package root, or unreadable: keep walking up.
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new BuildToolsError(
        "ENGINE_UNAVAILABLE",
        `cannot find the ${SDK_PACKAGE_NAME} package root above ${fromDirectory}`,
      );
    }
    directory = parent;
  }
}

/**
 * Resolves `@expo/fingerprint` as a dependency of the SDK package (a
 * `createRequire` rooted at the SDK's package.json), loads it and checks that
 * its version is the SDK's exact pin. A different version (an override or a
 * broken install) is an error, not a silent engine change.
 */
export function resolveEngine(sdkRoot: string = findSdkRoot()): ResolvedEngine {
  const sdkPackageJson = path.join(sdkRoot, "package.json");
  let pinned: unknown;
  try {
    pinned = (readJson(sdkPackageJson).dependencies as Record<string, unknown> | undefined)?.[
      ENGINE_PACKAGE_NAME
    ];
  } catch (error) {
    throw new BuildToolsError(
      "ENGINE_UNAVAILABLE",
      `cannot read ${sdkPackageJson}: ${causeMessage(error)}`,
      { cause: error },
    );
  }
  if (typeof pinned !== "string" || pinned.length === 0) {
    throw new BuildToolsError(
      "ENGINE_UNAVAILABLE",
      `${sdkPackageJson} declares no ${ENGINE_PACKAGE_NAME} dependency`,
    );
  }

  const sdkRequire = createRequire(sdkPackageJson);
  let enginePackageJson: string;
  let version: unknown;
  let module: EngineModule;
  let config: EngineConfigModule;
  try {
    enginePackageJson = sdkRequire.resolve(`${ENGINE_PACKAGE_NAME}/package.json`);
    version = readJson(enginePackageJson).version;
    const packageRoot = path.dirname(enginePackageJson);
    module = sdkRequire(sdkRequire.resolve(ENGINE_PACKAGE_NAME)) as EngineModule;
    // The engine's own config loader, so the project's fingerprint.config.js
    // is read exactly as the engine reads it. Internal to the engine; safe
    // because the engine version is pinned exactly and checked below.
    config = sdkRequire(path.join(packageRoot, "build", "Config.js")) as EngineConfigModule;
  } catch (error) {
    throw new BuildToolsError(
      "ENGINE_UNAVAILABLE",
      `cannot load ${ENGINE_PACKAGE_NAME} from ${sdkRoot}: ${causeMessage(error)}. Reinstall dependencies so ${SDK_PACKAGE_NAME} gets its ${ENGINE_PACKAGE_NAME} ${pinned}.`,
      { cause: error },
    );
  }

  if (version !== pinned) {
    throw new BuildToolsError(
      "ENGINE_VERSION_MISMATCH",
      `${SDK_PACKAGE_NAME} requires ${ENGINE_PACKAGE_NAME} ${pinned}, but ${String(version)} was resolved at ${enginePackageJson}. Remove any override or resolution of ${ENGINE_PACKAGE_NAME} that applies to ${SDK_PACKAGE_NAME} and reinstall.`,
    );
  }
  if (typeof module.createFingerprintAsync !== "function" || typeof config.loadConfigAsync !== "function") {
    throw new BuildToolsError(
      "ENGINE_UNAVAILABLE",
      `${ENGINE_PACKAGE_NAME} ${version} at ${enginePackageJson} does not have the expected API`,
    );
  }

  return {
    engine: `${ENGINE_PACKAGE_NAME}@${version}`,
    version,
    packageRoot: path.dirname(enginePackageJson),
    module,
    config,
  };
}

function assertPlatform(platform: unknown): asserts platform is FingerprintPlatform {
  if (platform !== "ios" && platform !== "android") {
    throw new BuildToolsError(
      "INVALID_ARGUMENT",
      `platform must be "ios" or "android", got ${JSON.stringify(platform)}`,
    );
  }
}

/**
 * The app root must be an existing directory with a package.json. Returned as
 * its real path: the engine resolves config plugins and modules through real
 * paths and records them relative to the root, so a root spelled through a
 * symlink gives another digest. The native builds pass the real path.
 */
function resolveAppRoot(appRoot: unknown): string {
  if (typeof appRoot !== "string" || appRoot.length === 0) {
    throw new BuildToolsError("INVALID_ARGUMENT", "an explicit app root is required");
  }
  const resolved = path.resolve(appRoot);
  let isDirectory = false;
  try {
    isDirectory = statSync(resolved).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    throw new BuildToolsError("INVALID_APP_ROOT", `app root is not a directory: ${resolved}`);
  }
  try {
    if (!statSync(path.join(resolved, "package.json")).isFile()) {
      throw new Error("not a file");
    }
  } catch {
    throw new BuildToolsError(
      "INVALID_APP_ROOT",
      `app root has no package.json: ${resolved}. Pass the React Native app's root directory, not its ios/ or android/ directory or a monorepo root.`,
    );
  }
  return realpathSync.native(resolved);
}

// Ignore machine-local build, signing and IDE artifacts. Bump SDK_FINGERPRINT_RULES_VERSION
// whenever the exclusions or SwiftPM detection change.
const SDK_IGNORE_PATHS = [
  "**/android/.kotlin/**/*",
  "**/android/local.properties",
  "**/android/.idea/**/*",
  "**/android/**/*.iml",
  "**/android/*/build/**/*",
  "**/android/*/.gradle/**/*",
  "**/android/*/.cxx/**/*",
  "**/android/**/*.keystore",
  "**/android/**/*.jks",
  "**/xcuserdata/**/*",
  "**/DerivedData/**/*",
  "**/ios/**/*.ipa",
  "**/ios/**/*.dSYM.zip",
];

/**
 * Xcode generates this lockfile locally in SwiftPM mode. A clean CI checkout may not have
 * it.
 */
const SWIFTPM_IGNORE_PATHS = [
  "ios/**/xcshareddata/swiftpm/Package.resolved",
  "iOS/**/xcshareddata/swiftpm/Package.resolved",
];

/** The marker `npx react-native spm add` writes into the converted `.xcodeproj`. */
const SWIFTPM_MODE_MARKER = ".spm-injected.json";

/** Whether any `<iosRoot>/*.xcodeproj` of the app carries React Native's SwiftPM-mode marker. */
function isSwiftPMProject(appRoot: string): boolean {
  for (const name of ["ios", "iOS"]) {
    let entries: string[];
    try {
      if (!statSync(path.join(appRoot, name)).isDirectory()) continue;
      entries = readdirSync(path.join(appRoot, name));
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith(".xcodeproj")) continue;
      try {
        statSync(path.join(appRoot, name, entry, SWIFTPM_MODE_MARKER));
        return true;
      } catch {
        // no marker in this project
      }
    }
    return false;
  }
  return false;
}

/**
 * The engine reported a source for the platform's native directory. Its hash
 * may be null: the engine excludes generated native directories of a CNG
 * project, and that is a valid result.
 */
function hasNativeDirectorySource(sources: FingerprintSource[], platform: FingerprintPlatform): boolean {
  return sources.some((source) => {
    if (!("filePath" in source) || typeof source.filePath !== "string") {
      return false;
    }
    const filePath = source.filePath.replaceAll("\\", "/");
    return filePath === platform || filePath.startsWith(`${platform}/`);
  });
}

/**
 * Computes the native fingerprint for an explicit app root and platform with
 * the SDK's pinned engine. Throws `BuildToolsError`; never falls back to
 * another engine or returns an empty digest.
 */
export async function computeNativeFingerprint(input: {
  appRoot: string;
  platform: FingerprintPlatform;
}): Promise<NativeFingerprintResult> {
  return withNodeEnvironment(() => computeFingerprint(input));
}

// Pin the child Node executable and sort locale for each computation. Restore process
// settings before allowing another calculation.
let pendingCalculation: Promise<unknown> = Promise.resolve();
const SORT_COLLATOR = new Intl.Collator("en-US");

function withNodeEnvironment<T>(compute: () => Promise<T>): Promise<T> {
  const calculation = pendingCalculation.then(async () => {
    const localeCompare = String.prototype.localeCompare;
    // Only the form the engine calls; a call that names its own locale keeps it.
    String.prototype.localeCompare = function (this: string, ...args: Parameters<string["localeCompare"]>): number {
      const [that, locales, options] = args;
      return locales === undefined && options === undefined
        ? SORT_COLLATOR.compare(String(this), that)
        : localeCompare.apply(this, args);
    };
    const pathKey = process.platform === "win32"
      ? Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "Path"
      : "PATH";
    const previous = process.env[pathKey];
    // POSIX child_process normally searches /usr/bin:/bin when PATH is absent;
    // keep that default so npm can still start its shell.
    const inherited = previous ?? (process.platform === "win32" ? "" : "/usr/bin:/bin");
    process.env[pathKey] = [path.dirname(process.execPath), inherited].filter(Boolean).join(path.delimiter);
    try {
      return await compute();
    } finally {
      String.prototype.localeCompare = localeCompare;
      if (previous === undefined) delete process.env[pathKey];
      else process.env[pathKey] = previous;
    }
  });
  pendingCalculation = calculation.catch(() => {});
  return calculation;
}

async function computeFingerprint(input: {
  appRoot: string;
  platform: FingerprintPlatform;
}): Promise<NativeFingerprintResult> {
  assertSupportedNode();
  assertPlatform(input.platform);
  const platform = input.platform;
  const appRoot = resolveAppRoot(input.appRoot);
  const engine = resolveEngine();
  // Fail on a config file the engine would silently drop, rather than hash
  // without the settings the project asked for.
  const configPath = assertProjectConfigApplies(appRoot);

  let projectConfig: EngineProjectConfig | null;
  try {
    projectConfig = await engine.config.loadConfigAsync(appRoot, true);
  } catch (error) {
    throw new BuildToolsError(
      "INVALID_PROJECT_CONFIG",
      `cannot load ${configPath ?? "fingerprint.config.js"} in ${appRoot}: ${causeMessage(error)}`,
      { cause: error },
    );
  }
  const projectHook = projectConfig?.fileHookTransform;
  if (projectHook !== undefined && projectHook !== null && typeof projectHook !== "function") {
    throw new BuildToolsError(
      "INVALID_PROJECT_CONFIG",
      `fileHookTransform in ${configPath ?? `${appRoot}/fingerprint.config.js`} is not a function`,
    );
  }

  const versionNormalization = projectConfig?.preset !== "strict";
  const options: EngineOptions = {
    platforms: [platform],
    silent: true,
    // The engine adds these to its defaults and the project's own ignorePaths
    // and .fingerprintignore.
    ignorePaths: platform === "ios" && isSwiftPMProject(appRoot) ? [...SDK_IGNORE_PATHS, ...SWIFTPM_IGNORE_PATHS] : SDK_IGNORE_PATHS,
    // An explicit fileHookTransform replaces the project's own, so the
    // normalizing hook runs the project's hook first.
    ...(versionNormalization ? { fileHookTransform: createVersionNormalizingHook(projectHook ?? undefined) } : {}),
  };

  let result: Fingerprint;
  try {
    result = await engine.module.createFingerprintAsync(appRoot, options);
  } catch (error) {
    throw new BuildToolsError(
      "CALCULATOR_FAILED",
      `${engine.engine} failed for ${platform} at ${appRoot}: ${causeMessage(error)}`,
      { cause: error },
    );
  }

  if (typeof result?.hash !== "string" || !/^[0-9a-f]+$/.test(result.hash)) {
    throw new BuildToolsError(
      "CALCULATOR_FAILED",
      `${engine.engine} returned no usable digest for ${platform} at ${appRoot}`,
    );
  }
  const sources = Array.isArray(result.sources) ? result.sources : [];
  // Both RN CLI and Expo autolinking emit this contents source on success,
  // including when there are no linked dependencies. The engine otherwise
  // swallows a failed child process and returns a deceptively usable hash.
  const hasAutolinking = sources.some((source) => source.type === "contents" &&
    (source.id === "rncoreAutolinkingConfig" || source.id === `rncoreAutolinkingConfig:${platform}`));
  if (!hasAutolinking && resolvesFromApp(appRoot, "react-native/package.json")) {
    throw new BuildToolsError(
      "CALCULATOR_FAILED",
      `React Native autolinking could not be collected for ${platform} at ${appRoot} with Node.js ${process.execPath}. Check the project's React Native or Expo autolinking command and installed dependencies; no partial fingerprint was accepted.`,
    );
  }
  // The engine reads the Expo config wherever `expo/config` resolves, and
  // likewise only prints a line when that fails (a throwing app.config.js, an
  // Expo env loader the running Node.js cannot run) and hashes without it.
  const hasExpoConfig = sources.some((source) => source.type === "contents" && source.id === "expoConfig");
  if (!hasExpoConfig && resolvesFromApp(appRoot, "expo/config") && !skipsExpoConfig(projectConfig)) {
    throw new BuildToolsError(
      "CALCULATOR_FAILED",
      `the Expo config could not be loaded for ${platform} at ${appRoot} with Node.js ${process.versions.node} (${process.execPath}). The line "Cannot get Expo config from an Expo project" in this output has the cause; no partial fingerprint was accepted.`,
    );
  }
  if (!hasNativeDirectorySource(sources, platform)) {
    throw new BuildToolsError(
      "CALCULATOR_FAILED",
      `no ${platform} native project sources were found at ${appRoot}. The app root must hold the native project in its ${platform} directory; a native project outside the React Native app's directory is not supported. For an Expo CNG project, run prebuild first.`,
    );
  }

  return {
    fingerprint: result.hash,
    engine: versionNormalization
      ? `${engine.engine} codemagic-patch-rules@${SDK_FINGERPRINT_RULES_VERSION} version-normalization@${VERSION_NORMALIZATION_RULES_VERSION}`
      : `${engine.engine} codemagic-patch-rules@${SDK_FINGERPRINT_RULES_VERSION}`,
    platform,
    appRoot,
    versionNormalization,
    sources,
  };
}

function resolvesFromApp(appRoot: string, request: string): boolean {
  try {
    createRequire(path.join(appRoot, "package.json")).resolve(request);
    return true;
  } catch {
    return false;
  }
}

/** `SourceSkips.ExpoConfigAll` of the pinned engine: the project leaves the Expo config out of the hash. */
const EXPO_CONFIG_ALL = 256;

function skipsExpoConfig(config: EngineProjectConfig | null): boolean {
  const skips: unknown = config?.sourceSkips;
  return Array.isArray(skips) ? skips.includes("ExpoConfigAll") : typeof skips === "number" && (skips & EXPO_CONFIG_ALL) !== 0;
}
