import { openBrowser } from "../../browserOpen";
import { writeNote, writeWarning } from "../../notice";
import { onInterrupt } from "../../progress";
import {
  type ConfirmRequest,
  PromptAbortError,
  type SelectChoice,
} from "../../prompt";
import { describeDomainProblem } from "../../selfhostInstall";
import { renderStopRequested } from "../../selfhostSetupCopy";
import {
  paletteFor,
  writeNotice,
  type SelfhostSession,
} from "../selfhostSession";
import { type CommandDeps } from "../shared";

/**
 * One paragraph: a line, or every line of a rendered block, said together.
 *
 * Together matters. In a terminal each paragraph is spaced from the last on
 * the prompt tree's guide line, so a block handed over a line at a time would
 * come out as one paragraph per line.
 */
export function notice(
  deps: CommandDeps,
  message: string | readonly string[],
): void {
  writeNotice(deps, message);
}

export function noteBlock(
  deps: CommandDeps,
  title: string,
  lines: readonly string[],
): void {
  if (deps.stderr !== undefined) {
    writeNote(deps.stderr, title, [...lines], { indent: "" });
  }
}

export { paletteFor };

/** Clack's raw mode consumes Ctrl+C before it can generate SIGINT. */
export function onSignal(session: SelfhostSession, action: () => void): () => void {
  return onInterrupt(() => {
    session.progress.detail(renderStopRequested());
    action();
  });
}

export async function offerBrowserOpen(
  deps: CommandDeps,
  input: {
    abort?: "decline";
    lead?: string | readonly string[];
    message: string;
    url: string;
  },
): Promise<void> {
  if (deps.confirm === undefined) {
    return;
  }

  if (input.lead !== undefined) {
    notice(deps, input.lead);
  }

  const request = { initial: true, message: input.message };
  const open =
    input.abort === "decline"
      ? await confirmFinishStep(deps, request)
      : await deps.confirm(request);
  if (!open) {
    return;
  }

  if (!(await (deps.openBrowser ?? openBrowser)(input.url))) {
    notice(deps, [
      "A browser could not be opened here. Open this URL yourself:",
      `  ${input.url}`,
    ]);
  }
}

/**
 * Each step depends on the previous one’s output. Wait for confirmation before an
 * interactive install can proceed.
 */
export async function holdUntilConfirmed(
  deps: CommandDeps,
  input: { message: string; nudge: () => string[] },
): Promise<void> {
  for (;;) {
    const done =
      (await deps.confirm?.({ initial: true, message: input.message })) ?? true;
    if (done) {
      return;
    }

    notice(deps, input.nudge());
  }
}

export async function askChecked(
  deps: CommandDeps,
  input: {
    check: (value: string) => string | null;
    initial?: string;
    message: string;
    type: "password" | "text";
  },
): Promise<string> {
  for (;;) {
    const value = await askValue(deps, {
      ...(input.initial !== undefined ? { initial: input.initial } : {}),
      message: input.message,
      type: input.type,
    });
    const problem = input.check(value);
    if (problem === null) {
      return value;
    }

    // Named without echoing the value: some of these are secrets.
    notice(deps, problem);
  }
}

export async function askDomain(
  deps: CommandDeps,
  input: { initial?: string; message: string; purpose?: string; differentFrom?: readonly string[] },
): Promise<string> {
  if (input.purpose !== undefined) {
    notice(deps, input.purpose);
  }

  return askChecked(deps, {
    check: value => describeDomainProblem(value) ?? (
      input.differentFrom?.some(domain => domain.toLowerCase() === value.toLowerCase())
        ? "Use a different hostname for the API, downloads and origin."
        : null
    ),
    ...(input.initial !== undefined ? { initial: input.initial } : {}),
    message: input.message,
    type: "text",
  });
}

/**
 * Once the server is healthy, cancellation skips optional steps without undoing the install.
 */
export async function confirmFinishStep(
  deps: CommandDeps,
  request: ConfirmRequest,
  phase?: FinishPhase,
): Promise<boolean> {
  // Already told to stop, during a step that had no question of its own to
  // decline: asking now would be asking something the user has answered, and
  // the press they made had nowhere else to land.
  if (phase?.stopped() === true) {
    return false;
  }

  try {
    return (await deps.confirm?.(request)) ?? false;
  } catch (error) {
    if (error instanceof PromptAbortError) {
      return false;
    }

    throw error;
  }
}

/**
 * An image ref short enough for a note: a `@sha256:` digest cut to its first
 * 12 hex digits, the length docker itself shows. Display only; the full ref
 * is what runs, and what the closing summary prints.
 */
export function shortImageRef(ref: string): string {
  return ref.replace(/@sha256:([0-9a-f]{12})[0-9a-f]{52}$/u, "@sha256:$1…");
}

/**
 * Keep the upgrade plan visible with --yes. Cancelling here is safe because the upgrade
 * hasn't started.
 */
export async function confirmUpgradePlan(
  deps: CommandDeps,
  input: {
    ask: boolean;
    lines: readonly string[];
    question: string;
    warning?: readonly string[];
  },
): Promise<boolean> {
  if (deps.stderr !== undefined) {
    writeNote(deps.stderr, "Upgrade plan", [...input.lines]);
    if (input.warning !== undefined) {
      writeWarning(deps.stderr, input.warning);
    }
  }
  if (!input.ask) {
    return true;
  }

  return confirmFinishStep(deps, {
    active: "Yes, upgrade",
    inactive: "No",
    initial: false,
    message: input.question,
  });
}

/**
 * The finish phase's own interrupt state, threaded to every confirm it asks.
 *
 * A press that lands between the waits — on a probe, a check, a settling line
 * — has no local wait to abandon, so it is carried here until the next
 * question, which then answers itself with "not now". That is what turns an
 * interrupt anywhere in the phase into the same complete-with-next-steps
 * ending a declined step produces.
 */
export type FinishPhase = { stopped: () => boolean };

export async function askValue(
  deps: CommandDeps,
  request: {
    initial?: string;
    message: string;
    optional?: boolean;
    type: "password" | "text";
  },
): Promise<string> {
  const answer = await deps.prompt?.(
    request.type === "password"
      ? { message: request.message, type: "password" }
      : {
          ...(request.initial !== undefined ? { initial: request.initial } : {}),
          message: request.message,
          ...(request.optional === true ? { optional: true } : {}),
          type: "text",
        },
  );
  return (typeof answer === "string" ? answer : (answer?.[0] ?? "")).trim();
}

/**
 * The select's half of the same normalization.
 *
 * Its fallback is the caller's, not a shared default: an answerless select is
 * "no choice was made", and what that means differs by question — the recovery
 * edge falls back to its own least-destructive default, the delivery select to
 * no CDN at all.
 */
export async function askSelect(
  deps: CommandDeps,
  request: {
    choices: SelectChoice[];
    fallback: string;
    initial?: number;
    message: string;
  },
): Promise<string> {
  const answer = await deps.prompt?.({
    choices: request.choices,
    ...(request.initial !== undefined ? { initial: request.initial } : {}),
    message: request.message,
    type: "select",
  });
  return typeof answer === "string" ? answer : (answer?.[0] ?? request.fallback);
}
