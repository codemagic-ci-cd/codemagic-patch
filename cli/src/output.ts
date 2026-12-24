import { Writable } from "node:stream";

import pc from "picocolors";

import { getProblemTypeSuffix, type ProblemDetails } from "./problem-details";
import { deriveProblemHint } from "./releaseHints";

export type WritableStream = {
  /** The terminal's width, when the stream is one; unset for pipes and files. */
  columns?: number;
  isTTY?: boolean;
  write: (chunk: string) => void;
};

export type StructuredOutputFormat = "json" | "table";

export type StructuredOutputSelection = {
  format: StructuredOutputFormat;
  source: "default" | "explicit";
  stdout: "pipe" | "tty";
};

export function writeJson(
  stream: { write: (chunk: string) => void },
  value: unknown,
): void {
  stream.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function writeLine(
  stream: { write: (chunk: string) => void },
  line: string,
): void {
  stream.write(`${line}\n`);
}

export function selectStructuredOutputFormat(
  requestedFormat: StructuredOutputFormat | undefined,
  stdout: WritableStream,
): StructuredOutputSelection {
  const stdoutKind = isInteractiveOutput(stdout) ? "tty" : "pipe";
  const defaultFormat = stdoutKind === "tty" ? "table" : "json";

  return {
    format: requestedFormat ?? defaultFormat,
    source: requestedFormat === undefined ? "default" : "explicit",
    stdout: stdoutKind,
  };
}

export function renderGenericTable(value: unknown): string {
  if (Array.isArray(value)) {
    return renderArrayTable(value);
  }

  if (isRecord(value)) {
    const rows = flattenRecord(value);
    return renderTable(
      ["key", "value"],
      rows.length === 0
        ? [["-", "-"]]
        : rows.map(([key, cellValue]) => [key, formatTableValue(cellValue)]),
    );
  }

  return renderTable([value === null ? "result" : typeof value], [
    [formatTableValue(value)],
  ]);
}

export function isInteractiveOutput(stream: WritableStream): boolean {
  return stream.isTTY === true;
}

/**
 * A terminal AND a real Node stream. clack draws through a Writable, so an
 * injected plain-object writer — tests, embedders — has to fall back to plain
 * lines even when it claims to be a tty.
 */
export function isInteractiveWritable(
  stream: WritableStream,
): stream is Writable & WritableStream {
  return isInteractiveOutput(stream) && stream instanceof Writable;
}

function renderArrayTable(values: unknown[]): string {
  if (values.length === 0) {
    return renderTable(["value"], [["-"]]);
  }

  const recordRows = values.filter(isRecord);
  if (recordRows.length === values.length) {
    const keys = Array.from(
      new Set(recordRows.flatMap((row) => Object.keys(row))),
    );
    return renderTable(
      keys.length === 0 ? ["value"] : keys,
      recordRows.map((row) =>
        keys.length === 0
          ? ["-"]
          : keys.map((key) => formatTableValue(row[key])),
      ),
    );
  }

  return renderTable(
    ["value"],
    values.map((row) => [formatTableValue(row)]),
  );
}

function flattenRecord(
  value: Record<string, unknown>,
  prefix = "",
): Array<[string, unknown]> {
  return Object.entries(value).flatMap(([key, nestedValue]) => {
    const path = prefix.length === 0 ? key : `${prefix}.${key}`;

    if (isRecord(nestedValue)) {
      const nestedRows = flattenRecord(nestedValue, path);
      return nestedRows.length === 0 ? [[path, nestedValue]] : nestedRows;
    }

    return [[path, nestedValue]];
  });
}

/**
 * Control characters as visible escapes. Table cells carry text that devices
 * and people wrote (a failure reason, a message, a release note), and a raw
 * newline there would add a row while an escape sequence would drive the
 * terminal. `--format json` is untouched: JSON escapes them itself.
 */
export function escapeControlCharacters(text: string): string {
  return text.replace(
    /\p{Cc}/gu,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * `styleCell` colours a cell after it is escaped and measured, so the colour
 * codes survive the escaping and do not count toward the column width.
 */
export function renderTable(
  headers: string[],
  rows: string[][],
  styleCell?: (cell: string, columnIndex: number) => string,
): string {
  const normalizedRows = (rows.length === 0 ? [headers.map(() => "-")] : rows).map(
    (row) => row.map(escapeControlCharacters),
  );
  const widths = headers.map((header, index) =>
    Math.max(
      header.length,
      ...normalizedRows.map((row) => (row[index] ?? "").length),
    ),
  );

  const renderRow = (
    row: string[],
    style?: (cell: string, columnIndex: number) => string,
  ) =>
    row
      .map((cell, index) => {
        const padding = " ".repeat(
          Math.max(0, (widths[index] ?? cell.length) - cell.length),
        );
        return `${style ? style(cell, index) : cell}${padding}`;
      })
      .join("  ")
      .trimEnd();

  return `${[
    renderRow(headers.map((header) => header.toUpperCase())),
    ...normalizedRows.map((row) => renderRow(row, styleCell)),
  ].join("\n")}\n`;
}

function formatTableValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "-";
  }

  if (typeof value === "string") {
    return value.length === 0 ? "-" : value;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return JSON.stringify(value);
}

/** Binary units, labelled as the dashboard labels them. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "-";
  }

  if (bytes < 1024) {
    return `${bytes} B`;
  }

  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(value >= 10 || value % 1 === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

/**
 * A server `success_rate` as a percentage. The server sends a 0–1 fraction, or
 * null when nothing was applied or failed; the CLI never computes one.
 */
export function formatSuccessRate(rate: unknown, absent = "-"): string {
  return typeof rate === "number" ? `${(rate * 100).toFixed(1)}%` : absent;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readCell(
  record: Record<string, unknown>,
  key: string,
  fallback = "-",
): string {
  const value = record[key];
  if (value === null || value === undefined || value === "") {
    return fallback;
  }

  return String(value);
}

/** `detailLines`, when given, stand in for the server's `detail`. */
export function renderProblemDetails(
  problem: ProblemDetails,
  palette: Palette = PLAIN_PALETTE,
  detailLines?: readonly string[],
): string {
  const lines: string[] = [];
  const title = typeof problem.title === "string" ? problem.title : "Request failed";
  const status = typeof problem.status === "number" ? ` (${problem.status})` : "";

  lines.push(palette.err(`${title}${status}`));

  if (detailLines !== undefined) {
    lines.push(...detailLines);
  } else if (typeof problem.detail === "string" && problem.detail.length > 0) {
    lines.push(problem.detail);
  }

  if (typeof problem.type === "string" && problem.type.length > 0) {
    lines.push(palette.dim(`type: ${problem.type}`));
  }

  const hint =
    typeof problem.hint === "string" && problem.hint.length > 0
      ? problem.hint
      : deriveProblemHint(problem);
  if (hint !== null) {
    lines.push(palette.dim(`Hint: ${hint}`));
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

  return `${lines.join("\n")}\n`;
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

/**
 * The semantic colour vocabulary. Call sites ask for meaning ("this is an
 * error"), never for a colour, so the palette stays the single place that can
 * change how the CLI looks.
 */
export type Palette = {
  bold: (value: string) => string;
  dim: (value: string) => string;
  err: (value: string) => string;
  heading: (value: string) => string;
  ok: (value: string) => string;
  /**
   * Something the user is about to enter somewhere else — a DNS record, a
   * form field, a dropdown choice, a policy to paste. clack draws the prompt
   * that is waiting for the user in cyan, and this is the same claim on their
   * attention: the thing to act on now. Colour alone, no weight: a console
   * screen's worth of fields in bold would shout.
   */
  value: (value: string) => string;
  warn: (value: string) => string;
};

/** A palette that renders everything unstyled; the default everywhere. */
export const PLAIN_PALETTE: Palette = buildPalette(false);

/**
 * Colour is decided per-stream and never from the ambient process. Every
 * writer in this CLI is injected (see CommandDeps), so picocolors' own
 * process.stdout sniffing would colour output that is really being piped —
 * in tests, in embedders, and in `cmpatch ... | jq`. NO_COLOR and FORCE_COLOR
 * win over the TTY check, per https://no-color.org.
 */
export function createPalette(
  stream: WritableStream,
  env: Record<string, string | undefined> = {},
): Palette {
  return buildPalette(isColorEnabled(stream, env));
}

/**
 * Colours an already-rendered table instead of threading a palette through the
 * ten per-command `renderTable` implementations.
 */
export function colorizeTable(table: string, palette: Palette): string {
  const lines = table.split("\n");
  const header = lines[0];

  // Not everything routed through a table renderer is a table: some commands
  // hand back a key/value listing, and an empty result is a line of prose. A
  // header row is upper-case by construction — either written that way in the
  // command spec or upper-cased by renderTable — and nothing else here is, so
  // that is the test. Emphasising a data row would be worse than emphasising
  // nothing.
  if (header === undefined || header.length === 0 || /[a-z]/.test(header)) {
    return table;
  }

  return [palette.heading(header), ...lines.slice(1)].join("\n");
}

function isColorEnabled(
  stream: WritableStream,
  env: Record<string, string | undefined>,
): boolean {
  if (typeof env.NO_COLOR === "string" && env.NO_COLOR.length > 0) {
    return false;
  }

  if (typeof env.FORCE_COLOR === "string" && env.FORCE_COLOR.length > 0) {
    return env.FORCE_COLOR !== "0";
  }

  if (env.TERM === "dumb") {
    return false;
  }

  return isInteractiveOutput(stream);
}

function buildPalette(enabled: boolean): Palette {
  const colors = pc.createColors(enabled);

  return {
    bold: colors.bold,
    dim: colors.dim,
    err: colors.red,
    heading: colors.bold,
    ok: colors.green,
    value: colors.cyan,
    warn: colors.yellow,
  };
}
