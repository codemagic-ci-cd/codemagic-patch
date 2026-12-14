import { randomUUID } from "node:crypto";
import type { ServerUpdateInfo } from "@codemagic/patch-shared";

import { createTerminalConfirm, type ConfirmFn } from "./confirm";
import type { StartLoopbackLoginServer } from "./loopbackLoginServer";
import type { WritableStream } from "./output";
import { createInteractivePrompt, type PromptFn } from "./prompt";
import type { StartUpdateCheck } from "./updateNotice";

/**
 * Everything the CLI takes from the process, in one injectable value, so a test
 * drives the whole command — argv to exit code — without a network, a terminal,
 * or real waiting between retries. The file system is deliberately not in here:
 * tests point the command at a temp directory instead.
 */
export interface CliDeps {
  /** Idempotent hook called before confirmations/output to print `Using: …` once. */
  announceResolvedFlags?: () => void;
  /** See confirm.ts: override together with `stdin`/`stderr` in tests. */
  confirm: ConfirmFn;
  env: Record<string, string | undefined>;
  fetch: typeof globalThis.fetch;
  /** The clock `release inspect --wait` measures its timeout against. */
  now: () => number;
  /** Receives validated server-update headers from authenticated Patch requests. */
  onServerUpdate?: (update: ServerUpdateInfo) => void;
  /**
   * Best-effort default-browser launch for `login`; resolves false (never
   * throws) when nothing could be opened. Injected so tests stay spawn-free.
   */
  openBrowser?: (url: string) => Promise<boolean>;
  /** Interactive text/password/select prompt; omitted when non-interactive. */
  prompt?: PromptFn;
  randomUUID: () => string;
  sleep: (milliseconds: number) => Promise<void>;
  /** Loopback redirect listener for the browser login; injected for tests. */
  startLoopbackLoginServer?: StartLoopbackLoginServer;
  /**
   * Enables the one-time GitHub star notice after a first accepted release. Only
   * the bin supplies it, so a `runCli` test never reads or writes the machine's
   * star-notice state by accident.
   */
  showStarNotice?: boolean;
  /**
   * Starts the detached npm check behind the "newer version" notice. Only the bin
   * supplies it, and only from a build: without it the notice is off, so a `runCli`
   * test never reads or writes the update state of the machine it runs on.
   */
  startUpdateCheck?: StartUpdateCheck;
  stderr: WritableStream;
  stdin: { isTTY?: boolean };
  stdout: WritableStream;
}

export function createDefaultDeps(): CliDeps {
  return {
    confirm: createTerminalConfirm(),
    env: process.env,
    fetch: globalThis.fetch,
    now: Date.now,
    prompt: createInteractivePrompt(),
    randomUUID,
    sleep: (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
  };
}
