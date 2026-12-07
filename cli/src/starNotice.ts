import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  notifyOfGitHubStar,
  STAR_NOTICE_FILE_NAME,
} from "@codemagic/patch-shared";

import { PRODUCT_NAME, SOURCE_REPO_URL } from "./branding";
import { resolveConfigHome } from "./configStore";
import type { Palette, WritableStream } from "./output";

export function writeGitHubStarNotice(
  deps: {
    env: Record<string, string | undefined>;
    now: () => number;
    showStarNotice?: boolean;
    stderr: WritableStream;
    stdout: WritableStream;
  },
  jsonRequested: boolean,
  palette: Palette,
): void {
  if (deps.showStarNotice !== true) {
    return;
  }

  const statePath = (): string =>
    join(resolveConfigHome(deps.env), STAR_NOTICE_FILE_NAME);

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
    style: palette.dim,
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
