// Where the Capacitor CLI put one platform's web assets, from the environment it
// gives a hook (specs/build-metadata.md §5.3 rule 2). The paths follow the CLI's
// own `loadAndroidConfig` and `loadIOSConfig`, so the writer reads the directory
// the copy step filled.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { CapacitorPlatform } from './buildMetadata';
import { BuildToolsError } from './errors';

export type HookTarget = {
  platform: CapacitorPlatform;
  /** The app root (`CAPACITOR_ROOT_DIR`). */
  appRoot: string;
  /** The platform's web directory. */
  webDirectory: string;
  /** The app's `webDir` (`CAPACITOR_WEB_DIR`), when the CLI gave it. */
  sourceWebDirectory: string | undefined;
  /** Whether the Capacitor config sets `server.url`. */
  usesDevServer: boolean;
  /** Android only: `<android>/app/src`, whose other source sets the writer inspects. */
  androidSourceSetsDirectory: string | undefined;
  /** Where the writer keeps a copy of this platform's last record (§5.3 rule 8). */
  lastRecordFile: string | undefined;
};

type Env = Readonly<Record<string, string | undefined>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function readConfig(env: Env): Record<string, unknown> {
  const raw = env.CAPACITOR_CONFIG;
  if (raw === undefined || raw === '') {
    return {};
  }
  let config: unknown;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    throw new BuildToolsError('INVALID_ARGUMENT', 'CAPACITOR_CONFIG is not JSON', { cause: error });
  }
  if (!isRecord(config)) {
    throw new BuildToolsError('INVALID_ARGUMENT', 'CAPACITOR_CONFIG is not a JSON object');
  }
  return config;
}

/**
 * `ios.path` / `android.path`, defaulted as the Capacitor CLI defaults it: only a
 * missing value becomes the platform name, so an empty string is the app root.
 */
function platformPath(config: Record<string, unknown>, platform: CapacitorPlatform): string {
  const block = config[platform];
  return isRecord(block) && typeof block.path === 'string' ? block.path : platform;
}

/**
 * The iOS web directory. A project from before Capacitor 3 keeps `public` next
 * to the Xcode project instead of inside the target directory; the CLI tells
 * the two apart by the `sourceTree` of the `public` reference, and so does this.
 */
function iosWebDirectory(platformDirectory: string): string {
  const projectDirectory = path.join(platformDirectory, 'App');
  try {
    const project = readFileSync(path.join(projectDirectory, 'App.xcodeproj', 'project.pbxproj'), 'utf8');
    if (/path\s=\spublic[\s\S]+?sourceTree\s=\s([^;]+)/.exec(project)?.[1] === 'SOURCE_ROOT') {
      return path.join(projectDirectory, 'public');
    }
  } catch {
    // No readable project file: the default location, as in the CLI.
  }
  return path.join(projectDirectory, 'App', 'public');
}

/**
 * The platform and directories of this hook run. Returns null for a platform
 * the SDK has no native side for (a community platform such as Electron).
 */
export function resolveHookTarget(env: Env): HookTarget | null {
  const appRoot = nonEmptyString(env.CAPACITOR_ROOT_DIR);
  const platformName = nonEmptyString(env.CAPACITOR_PLATFORM_NAME);
  if (appRoot === undefined || platformName === undefined) {
    throw new BuildToolsError(
      'INVALID_ARGUMENT',
      'CAPACITOR_ROOT_DIR and CAPACITOR_PLATFORM_NAME are not set. This command runs as a Capacitor CLI hook: run `npx cap copy` or `npx cap sync`.',
    );
  }
  if (!path.isAbsolute(appRoot)) {
    throw new BuildToolsError('INVALID_ARGUMENT', `CAPACITOR_ROOT_DIR is not an absolute path: ${appRoot}`);
  }
  if (platformName !== 'ios' && platformName !== 'android') {
    return null;
  }

  const config = readConfig(env);
  const platformDirectory = path.resolve(appRoot, platformPath(config, platformName));
  const server = config.server;
  return {
    platform: platformName,
    appRoot,
    webDirectory:
      platformName === 'ios'
        ? iosWebDirectory(platformDirectory)
        : path.join(platformDirectory, 'app', 'src', 'main', 'assets', 'public'),
    sourceWebDirectory: nonEmptyString(env.CAPACITOR_WEB_DIR),
    usesDevServer: isRecord(server) && nonEmptyString(server.url) !== undefined,
    androidSourceSetsDirectory: platformName === 'android' ? path.join(platformDirectory, 'app', 'src') : undefined,
    lastRecordFile: lastRecordFile(appRoot, platformName),
  };
}

/**
 * The conventional place for a tool's cache: no build packages it, a
 * `node_modules` ignore rule covers it, and a clean checkout has none, so its
 * first copy stamps now. It goes under the `node_modules` that is already
 * there, the app's own or the one of the workspace root that hoists it, where
 * the copy sits under the app's path; none is created, so with none there is
 * no copy.
 */
function lastRecordFile(appRoot: string, platformName: 'ios' | 'android'): string | undefined {
  let directory = appRoot;
  while (!existsSync(path.join(directory, 'node_modules'))) {
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
  return path.join(
    directory,
    'node_modules',
    '.cache',
    'codemagic-patch',
    // The app's own path below that directory: two apps never share a copy.
    path.relative(directory, appRoot),
    `build-record-${platformName}.json`,
  );
}
