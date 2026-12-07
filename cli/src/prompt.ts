import {
  confirm as clackConfirm,
  isCancel,
  multiselect as clackMultiselect,
  password as clackPassword,
  select as clackSelect,
  text as clackText,
} from "@clack/prompts";

export type SelectChoice = {
  /** Shown beside the focused choice, for detail that would crowd the title. */
  hint?: string;
  title: string;
  value: string;
};

export type PromptRequest =
  /**
   * `optional` is the only way an empty answer reaches a caller: every other
   * text prompt rejects one, so a step that offers "press Enter to skip" has
   * to say so here or the offer is a dead end the user cannot get out of.
   */
  | { initial?: string; message: string; optional?: boolean; type: "text" }
  | { message: string; type: "password" }
  | {
      choices: SelectChoice[];
      initial?: number;
      message: string;
      type: "select";
    }
  | {
      choices: Array<SelectChoice & { selected?: boolean }>;
      message: string;
      min?: number;
      type: "multiselect";
    };

export type PromptFn = (request: PromptRequest) => Promise<string | string[]>;

// Confirm prompts are kept separate from PromptFn so existing callers that
// consume a string answer stay strictly typed; a confirm resolves to a boolean.
export type ConfirmRequest = {
  /** Label for the "yes" answer; defaults to clack's "Yes". */
  active?: string;
  /** Label for the "no" answer; defaults to clack's "No". */
  inactive?: string;
  initial?: boolean;
  message: string;
};

export type ConfirmFn = (request: ConfirmRequest) => Promise<boolean>;

export class PromptAbortError extends Error {
  constructor() {
    super("Prompt aborted");
    this.name = "PromptAbortError";
  }
}

/**
 * Single owner of the clack cancel protocol. Every prompt resolves to either a
 * value or the cancel symbol, so Ctrl-C handling cannot drift between the
 * text/select prompts and the confirm prompt.
 */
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
  input: typeof process.stdin,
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
  stdin: typeof process.stdin,
  stderr: typeof process.stderr,
): PromptFn {
  // The prompt UI is written to stderr on purpose: stdout carries the
  // machine-readable command result (`--format json`), and must stay clean
  // even while the CLI is asking the user a question.
  const streams = { input: stdin, output: stderr };

  return async (request) => {
    switch (request.type) {
      case "text": {
        const answer = await runWithEofAbort(stdin, (signal) =>
          clackText({
            ...streams,
            initialValue: request.initial,
            message: request.message,
            signal,
            ...(request.optional === true ? {} : { validate: requireNonEmpty }),
          }),
        );
        // clack resolves an empty answer to `undefined` when the prompt has no
        // default value, which only an optional prompt can reach.
        return typeof answer === "string" ? answer : "";
      }
      case "password":
        return runWithEofAbort(stdin, (signal) =>
          clackPassword({
            ...streams,
            message: request.message,
            signal,
            validate: requireNonEmpty,
          }),
        );
      case "select":
        return runWithEofAbort(stdin, (signal) =>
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
      case "multiselect":
        return runWithEofAbort(stdin, (signal) =>
          clackMultiselect({
            ...streams,
            initialValues: request.choices
              .filter((choice) => choice.selected === true)
              .map((choice) => choice.value),
            message: request.message,
            options: request.choices.map((choice) => ({
              label: choice.title,
              value: choice.value,
            })),
            required: (request.min ?? 0) > 0,
            signal,
          }),
        );
    }
  };
}

export function createInteractiveConfirm(
  stdin: typeof process.stdin,
  stderr: typeof process.stderr,
): ConfirmFn {
  return async ({ active, inactive, initial, message }) =>
    runWithEofAbort(stdin, (signal) =>
      clackConfirm({
        active,
        inactive,
        initialValue: initial ?? false,
        input: stdin,
        message,
        output: stderr,
        signal,
      }),
    );
}
