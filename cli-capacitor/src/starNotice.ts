// Adapted from cli/src/starNotice.ts: plain line without a palette, sharing
// `star-notice.json` under the config home with `cmpatch` (R39).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  notifyOfGitHubStar,
  STAR_NOTICE_FILE_NAME,
} from "@codemagic/patch-shared";

import { PRODUCT_NAME, SOURCE_REPO_URL } from "./branding";
import type { CliDeps } from "./deps";
import { resolveUserConfigPath } from "./userConfig";

export function writeGitHubStarNotice(
  deps: Pick<CliDeps, "env" | "now" | "showStarNotice" | "stderr" | "stdout">,
  jsonRequested: boolean,
): void {
  if (deps.showStarNotice !== true) {
    return;
  }

  const statePath = (): string =>
    join(dirname(resolveUserConfigPath(deps.env)), STAR_NOTICE_FILE_NAME);

  notifyOfGitHubStar({
    env: deps.env,
    jsonRequested,
    now: deps.now(),
    productName: PRODUCT_NAME,
    readState: () => {
      try {
        return readFileSync(statePath(), "utf8");
      } catch (error) {
        if (isNotFoundError(error)) {
          return null;
        }
        throw error;
      }
    },
    repoUrl: SOURCE_REPO_URL,
    stderr: deps.stderr,
    stdout: deps.stdout,
    writeState: (text) => {
      const target = statePath();
      mkdirSync(dirname(target), { mode: 0o700, recursive: true });
      writeFileSync(target, text);
    },
  });
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
