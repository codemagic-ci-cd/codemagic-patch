import type { Readable, Writable } from "node:stream";

import type { WritableStream } from "./output";
import { createInteractiveConfirm, type ConfirmFn } from "./prompt";

export type { ConfirmFn };

/**
 * May this run stop and ask? Same gate as `cmpatch`: not opted out via
 * `--non-interactive`, a real terminal on both ends of the question (it is
 * drawn on stderr, so `2>file` must not block on a prompt nobody can see), and
 * not a CI job — plenty of runners allocate a tty, and a job that stops to ask
 * hangs until it times out.
 */
export function canPrompt(
  input: {
    env: Record<string, string | undefined>;
    stderr: WritableStream;
    stdin: { isTTY?: boolean };
  },
  nonInteractive = false,
): boolean {
  return (
    !nonInteractive &&
    !isContinuousIntegration(input.env) &&
    input.stdin.isTTY === true &&
    input.stderr.isTTY === true
  );
}

function isContinuousIntegration(
  env: Record<string, string | undefined>,
): boolean {
  const value = env.CI;

  return (
    typeof value === "string" &&
    value.length > 0 &&
    value !== "0" &&
    value !== "false"
  );
}

/** Interactive confirmation rendered via `@clack/prompts` on stderr. */
export function createTerminalConfirm(
  input: Readable = process.stdin,
  output: Writable = process.stderr,
): ConfirmFn {
  return createInteractiveConfirm(input, output);
}
