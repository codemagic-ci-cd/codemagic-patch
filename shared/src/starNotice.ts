/**
 * One-time "Star us on GitHub" courtesy line after a first accepted release,
 * shared by `cmpatch` and `cmpatch-capacitor`.
 *
 * Both CLIs point at the same state file under the shared config home, so a
 * machine that has seen the line from either CLI does not see it again from
 * the other.
 *
 * No `node:` imports here: the dashboard bundles this package's index, so the
 * file system is handed in by each CLI.
 */

import { isDoNotTrack, isEnabled } from "./envFlags";

export const STAR_NOTICE_FILE_NAME = "star-notice.json";

type Env = Record<string, string | undefined>;

function hasShownStarNotice(text: string | null): boolean {
  if (text === null) {
    return false;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }

  if (typeof parsed !== "object" || parsed === null) {
    return false;
  }

  const { shownAt } = parsed as Record<string, unknown>;
  return typeof shownAt === "string" || typeof shownAt === "number";
}

export interface GitHubStarNoticeRun {
  env: Env;
  /** `--format json` was asked for. */
  jsonRequested: boolean;
  now: number;
  productName: string;
  /** The state file's text, or null when missing. Called only when not silenced. */
  readState: () => string | null;
  repoUrl: string;
  stderr: { isTTY?: boolean; write: (chunk: string) => void };
  stdout: { isTTY?: boolean };
  /** Colours the notice; identity when absent. */
  style?: (line: string) => string;
  /** May throw (an unwritable home); nothing is printed then. */
  writeState: (text: string) => void;
}

/**
 * Prints the one-time GitHub star line after an accepted release. Never throws.
 *
 * Silent — and touches no files — unless a person is reading both streams: not
 * in CI, not when either stream is piped or JSON was asked for, and not when
 * `DO_NOT_TRACK` is `1` or `true`. Stamps the state file before printing so an
 * unwritable home is never spammed on every release.
 */
export function notifyOfGitHubStar(run: GitHubStarNoticeRun): void {
  if (
    run.stdout.isTTY !== true ||
    run.stderr.isTTY !== true ||
    run.jsonRequested ||
    isEnabled(run.env.CI) ||
    isDoNotTrack(run.env.DO_NOT_TRACK)
  ) {
    return;
  }

  try {
    if (hasShownStarNotice(run.readState())) {
      return;
    }

    run.writeState(`${JSON.stringify({ shownAt: new Date(run.now).toISOString() })}\n`);
    const line = `Enjoying ${run.productName}? Star us on GitHub: ${run.repoUrl}`;
    run.stderr.write(`${run.style?.(line) ?? line}\n`);
  } catch {
    // The notice is a courtesy; it never fails the release it follows.
  }
}
