// The command the SDK's `capacitor:copy:after` and `capacitor:sync:after` scripts
// run (specs/build-metadata.md §5.3). It takes no arguments: the Capacitor CLI
// says which app and platform through the environment. This file applies the
// opt-out, removes a record a run must not leave behind, and decides what to
// print and which exit code to give.

import { BUILD_METADATA_FILE_NAME } from './buildMetadata';
import { isBuildToolsError } from './errors';
import { resolveHookTarget, type HookTarget } from './hookTarget';
import {
  buildMetadataPath,
  isBuildMetadataOptedOut,
  removeBuildMetadata,
  SKIP_BUILD_FINGERPRINT_ENV,
  writeBuildMetadata,
} from './writer';

const TAG = '[codemagic-patch]';

export type CliIo = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
};

const processIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

export type CliOptions = {
  /** Where the Capacitor CLI's hook variables and the opt-out are read from; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Clock for the record's `buildTime`, in Unix milliseconds; defaults to `Date.now`. */
  now?: () => number;
};

function causeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Removes the record a failed or skipped run must not leave behind. Returns the
 * reason when it cannot, which the caller prints: a file that stays would be
 * packaged as if it were current.
 */
function removeStaleRecord(file: string): string | null {
  try {
    removeBuildMetadata(file);
    return null;
  } catch (error) {
    return causeMessage(error);
  }
}

function run(target: HookTarget, options: CliOptions, io: CliIo): number {
  const env = options.env ?? process.env;
  const output = buildMetadataPath(target.webDirectory);

  if (isBuildMetadataOptedOut(env)) {
    const failure = removeStaleRecord(output);
    if (failure !== null) {
      io.stderr(`${TAG} error: ${failure}\n`);
      return 1;
    }
    io.stderr(
      `${TAG} warning: ${SKIP_BUILD_FINGERPRINT_ENV}=1: ${BUILD_METADATA_FILE_NAME} is not written for ${target.platform}. ` +
        `This turns off the whole build record, embedded-baseline identification included.\n`,
    );
    return 0;
  }

  try {
    const result = writeBuildMetadata({ ...target, now: options.now });
    if (result.outcome === 'dev-server' || result.outcome === 'variant-assets') {
      removeBuildMetadata(output);
      io.stderr(
        result.outcome === 'dev-server'
          ? `${TAG} warning: ${target.webDirectory} has no index.html and the Capacitor config sets server.url, ` +
              `so this ${target.platform} build loads from a development server. ${BUILD_METADATA_FILE_NAME} is not written: ` +
              `embedded-baseline identification is disabled for this build.\n`
          : `${TAG} warning: ${result.directories.join(', ')} adds web assets from another Android source set. ` +
              `Which of them a build packages depends on its variant, so ${BUILD_METADATA_FILE_NAME} is not written: ` +
              `embedded-baseline identification is disabled for Android builds of this project. ` +
              `Keep web assets in app/src/main/assets/public only to enable it.\n`,
      );
      return 0;
    }
    if (result.lastRecordFailure !== undefined) {
      io.stderr(
        `${TAG} warning: could not keep a copy of the build record (${result.lastRecordFailure}). ` +
          `The next copy of this web build will stamp a new build time.\n`,
      );
    }
    io.stdout(
      result.outcome === 'unchanged'
        ? `${TAG} ${output} is up to date\n`
        : result.outcome === 'restored'
          ? `${TAG} wrote ${output} (${result.embeddedFileCount} files, same web build as the last copy: build time kept)\n`
          : `${TAG} wrote ${output} (${result.embeddedFileCount} files)\n`,
    );
    return 0;
  } catch (error) {
    const removal = removeStaleRecord(output);
    io.stderr(
      `${TAG} error: could not write ${BUILD_METADATA_FILE_NAME} for ${target.platform} (app root ${target.appRoot}): ` +
        `${causeMessage(error)}\n`,
    );
    if (removal !== null && removal !== causeMessage(error)) {
      io.stderr(`${TAG} error: and the earlier file could not be removed: ${removal}\n`);
    }
    io.stderr(
      `${TAG} error: this ${target.platform} build will carry no build record. Fix the cause and run \`npx cap sync\` again, ` +
        `or set ${SKIP_BUILD_FINGERPRINT_ENV}=1 to build without one.\n`,
    );
    return 1;
  }
}

/** Runs the hook. Returns the exit code: 0, 1 for a failed write, 2 for a run outside a Capacitor hook. */
export function main(options: CliOptions = {}, io: CliIo = processIo): number {
  let target: HookTarget | null;
  try {
    target = resolveHookTarget(options.env ?? process.env);
  } catch (error) {
    io.stderr(`${TAG} error: ${causeMessage(error)}\n`);
    return isBuildToolsError(error) && error.code === 'INVALID_ARGUMENT' ? 2 : 1;
  }
  if (target === null) {
    return 0;
  }
  return run(target, options, io);
}
