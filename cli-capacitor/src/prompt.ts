import type { Readable, Writable } from "node:stream";

import {
  confirm as clackConfirm,
  isCancel,
  password as clackPassword,
  select as clackSelect,
  text as clackText,
} from "@clack/prompts";

import { PromptAbortError } from "./errors";

export type SelectChoice = {
  hint?: string;
  title: string;
  value: string;
};

export type PromptRequest =
  | { initial?: string; message: string; optional?: boolean; type: "text" }
  | { message: string; type: "password" }
  | {
      choices: SelectChoice[];
      initial?: number;
      message: string;
      type: "select";
    };

export type PromptFn = (request: PromptRequest) => Promise<string>;

export type ConfirmOptions = {
  active?: string;
  inactive?: string;
  initial?: boolean;
};

export type ConfirmFn = (
  message: string,
  options?: ConfirmOptions,
) => Promise<boolean>;

function unwrap<Value>(answer: Value | symbol): Value {
  if (isCancel(answer)) {
    throw new PromptAbortError();
  }

  return answer as Value;
}

/**
 * Routes Ctrl-D / stream EOF through clack's AbortSignal cancellation path.
 * Without this, readline closes on Ctrl-D without resolving clack's prompt
 * promise, allowing Node to exit 0 with an empty event loop instead of
 * aborting with exit 130.
 */
async function runWithEofAbort<Value>(
  input: Readable,
  invoke: (signal: AbortSignal) => Promise<Value | symbol>,
): Promise<Value> {
  const controller = new AbortController();
  const onKeypress = (_chunk: string, key?: { ctrl?: boolean; name?: string }) => {
    if (key?.ctrl === true && key.name === "d") {
      controller.abort();
    }
  };
  const onEof = () => {
    controller.abort();
  };
  if (typeof input.on === "function") {
    input.on("keypress", onKeypress);
    input.once("end", onEof);
    input.once("close", onEof);
  }
  try {
    return unwrap(await invoke(controller.signal));
  } finally {
    if (typeof input.off === "function") {
      input.off("keypress", onKeypress);
      input.off("end", onEof);
      input.off("close", onEof);
    }
  }
}

function requireNonEmpty(value: string | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? undefined
    : "Value cannot be empty";
}

export function createInteractivePrompt(
  input: Readable = process.stdin,
  output: Writable = process.stderr,
): PromptFn {
  // Prompts render to stderr so stdout remains clean for structured JSON output.
  const streams = { input, output };

  return async (request) => {
    switch (request.type) {
      case "text": {
        const answer = await runWithEofAbort(input, (signal) =>
          clackText({
            ...streams,
            initialValue: request.initial,
            message: request.message,
            signal,
            ...(request.optional === true ? {} : { validate: requireNonEmpty }),
          }),
        );
        return typeof answer === "string" ? answer : "";
      }
      case "password":
        return runWithEofAbort(input, (signal) =>
          clackPassword({
            ...streams,
            message: request.message,
            signal,
            validate: requireNonEmpty,
          }),
        );
      case "select":
        return runWithEofAbort(input, (signal) =>
          clackSelect({
            ...streams,
            initialValue: request.choices[request.initial ?? 0]?.value,
            message: request.message,
            options: request.choices.map((choice) => ({
              ...(choice.hint === undefined ? {} : { hint: choice.hint }),
              label: choice.title,
              value: choice.value,
            })),
            signal,
          }),
        );
    }
  };
}

export function createInteractiveConfirm(
  input: Readable = process.stdin,
  output: Writable = process.stderr,
): ConfirmFn {
  return async (message, options) =>
    runWithEofAbort(input, (signal) =>
      clackConfirm({
        active: options?.active,
        inactive: options?.inactive,
        initialValue: options?.initial ?? false,
        input,
        message,
        output,
        signal,
      }),
    );
}
