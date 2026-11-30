import { getProblemTypeSuffix, type ProblemDetails } from "./problem-details";

export type WritableStream = {
  isTTY?: boolean;
  write: (chunk: string) => void;
};

export type OutputFormat = "json" | "text";

/**
 * The format a result is printed in: the one `--format` asked for, else `text` on a
 * terminal and `json` when stdout is piped — `cmpatch`'s rule (cli/src/output.ts
 * `selectStructuredOutputFormat`), so a script or an agent capturing stdout gets JSON
 * from either CLI without asking. Only the printed result follows this default: whether
 * a command may prompt, and whether progress lines go to stderr, follow `--format` as
 * given (`readFormat`), as in `cmpatch`, where only an explicit `json` never prompts.
 */
export function selectOutputFormat(
  requested: OutputFormat | undefined,
  stdout: WritableStream,
): OutputFormat {
  return requested ?? (stdout.isTTY === true ? "text" : "json");
}

export function writeLine(stream: WritableStream, line: string): void {
  stream.write(`${line}\n`);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Aligned `key: value` lines, indented under whatever sentence introduces them. */
export function renderFields(fields: Array<[string, string]>): string[] {
  const width = Math.max(...fields.map(([key]) => key.length)) + 1;

  return fields.map(([key, value]) => `  ${`${key}:`.padEnd(width)} ${value}`);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// The plain-text rendering of cli/src/output.ts `renderProblemDetails`
// (@codemagic/patch-cli 0.4.0), without the colour palette.
// `detailLines`, when given, stand in for the server's `detail`.
export function renderProblemDetails(
  problem: ProblemDetails,
  detailLines?: readonly string[],
): string {
  const lines: string[] = [];
  const title = typeof problem.title === "string" ? problem.title : "Request failed";
  const status = typeof problem.status === "number" ? ` (${problem.status})` : "";

  lines.push(`${title}${status}`);

  if (detailLines !== undefined) {
    lines.push(...detailLines);
  } else if (typeof problem.detail === "string" && problem.detail.length > 0) {
    lines.push(problem.detail);
  }

  if (typeof problem.type === "string" && problem.type.length > 0) {
    lines.push(`type: ${problem.type}`);
  }

  if (typeof problem.hint === "string" && problem.hint.length > 0) {
    lines.push(`Hint: ${problem.hint}`);
  }

  // A registration conflict's members are the two registrations in full: the
  // command words them as its detail lines, and `--format json` carries them.
  if (getProblemTypeSuffix(problem.type) !== "binary-version-conflict") {
    lines.push(
      ...describeFields(
        Object.entries(problem).filter(([key]) => !PROBLEM_HEADER_KEYS.includes(key)),
        "",
      ),
    );
  }

  return lines.join("\n");
}

const PROBLEM_HEADER_KEYS = ["detail", "hint", "status", "title", "type"];

/**
 * One `key: value` line per value that is set; a nested record or list is
 * indented under its key, and one with nothing set is left out with its key.
 */
function describeFields(
  entries: readonly [string, unknown][],
  indent: string,
): string[] {
  return entries.flatMap(([key, value]) => {
    if (value === null || value === undefined) {
      return [];
    }
    if (typeof value !== "object") {
      return [`${indent}${key}: ${String(value)}`];
    }
    const nested = Array.isArray(value)
      ? value.flatMap((item) => describeListItem(item, indent))
      : describeFields(Object.entries(value), `${indent}  `);
    return nested.length === 0 ? [] : [`${indent}${key}:`, ...nested];
  });
}

function describeListItem(item: unknown, indent: string): string[] {
  if (item === null || item === undefined) {
    return [];
  }
  if (!isRecord(item)) {
    return [`${indent}- ${typeof item === "object" ? JSON.stringify(item) : String(item)}`];
  }
  return describeFields(Object.entries(item), `${indent}  `).map((line, index) =>
    index === 0 ? `${indent}- ${line.slice(indent.length + 2)}` : line,
  );
}
