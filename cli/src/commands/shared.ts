import { resolve } from "node:path";
import type { ServerUpdateInfo } from "@codemagic/patch-shared";
import type { StartLoopbackLoginServer } from "../loopbackLoginServer";
import type { RunProcess } from "../remoteExec";
import type { DnsClient } from "../selfhostDns";
import type { ProbeTlsName } from "../selfhostTls";
import type { TcpConnect } from "../selfhostInstall";
import { isInteractiveOutput, type WritableStream } from "../output";
import { HttpStatusError } from "../http";
import { HttpProblemError, ServerFeatureUnavailableError } from "../problem-details";
import type { BinaryVersionFilterFlags } from "../commandTypes";
import type { ConfirmFn, PromptFn } from "../prompt";

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Thrown when the user explicitly declines an interactive mutation confirm.
 * Distinct from PromptAbortError (Ctrl-C → exit 130): a considered "No"
 * exits 1 with its own message so wrappers can tell decline from interrupt.
 */
export class DeclinedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeclinedError";
  }
}

type StatLike = {
  isDirectory: () => boolean;
  isFile: () => boolean;
};

type DirectoryEntryLike = {
  isDirectory: () => boolean;
  isFile: () => boolean;
  name: string;
};

export type CommandDeps = {
  computeFingerprint: (input: {
    platform: "android" | "ios";
    projectRoot: string;
  }) => Promise<string>;
  computeFingerprintDetails: (input: {
    platform: "android" | "ios";
    projectRoot: string;
  }) => Promise<{
    fingerprint: string;
    engine: string;
    sources: Array<{
      filePath?: string;
      type: string;
    }>;
  }>;
  /**
   * The default wiring binds confirm/prompt to the real process.stdin/stderr.
   * Tests (or embedders) that override `stdin` must also override `confirm`
   * and/or `prompt`, or the prompt will read the real process streams while
   * the TTY gate consults the injected `stdin`.
   */
  confirm?: ConfirmFn;
  /**
   * A plain TCP reachability check, used by `selfhost install`'s advisory
   * 80/443 probe. Injected for the same reason as `runProcess`: the whole
   * preflight is then exercisable without opening a socket.
   */
  connectTcp: TcpConnect;
  /**
   * DNS lookups for `selfhost install`'s record wait. Injected like
   * `connectTcp`, so the whole DNS step runs in tests without a resolver.
   */
  dnsClient: DnsClient;
  /**
   * A TLS handshake with an explicit SNI, for the CloudFront pre-cutover
   * check: `fetch` always sends the connected host as SNI, and the question
   * there is what the distribution offers for the *viewer* name.
   */
  probeTlsName: ProbeTlsName;
  env: Record<string, string | undefined>;
  fetch: typeof globalThis.fetch;
  now: () => number;
  /** Receives validated server-update headers from authenticated Patch requests. */
  onServerUpdate?: (update: ServerUpdateInfo) => void;
  /**
   * Best-effort default-browser launch for the loopback login; resolves false
   * (never throws) when nothing could be opened. Injected so
   * auth-command tests stay spawn-free.
   */
  openBrowser?: (url: string) => Promise<boolean>;
  /**
   * The OS this CLI runs on, `process.platform` unless injected: the
   * local-eval Docker preflight chooses its install and start paths by it,
   * and every path has to be exercisable from one test machine.
   */
  platform?: typeof process.platform;
  /** Loopback redirect listener for the browser login; injected for tests. */
  startLoopbackLoginServer?: StartLoopbackLoginServer;
  /** See the note on `confirm`: override together with `stdin` in tests. */
  prompt?: PromptFn;
  readFile: (path: string) => Promise<Buffer>;
  readDirectory: (path: string) => Promise<DirectoryEntryLike[]>;
  randomUUID: () => string;
  /**
   * The `selfhost` family's process primitive: unlike `runCommand`/
   * `streamCommand` it can write the child's stdin, which is how every secret
   * reaches the remote scripts without ever touching an argv. Injected so the
   * whole ssh layer is testable without launching a real `ssh`.
   */
  runProcess: RunProcess;
  runCommand: (
    command: string,
    args: string[],
    options: {
      cwd: string;
      cleanupOnInterrupt?: boolean;
      env?: Record<string, string | undefined>;
    },
  ) => Promise<{
    exitCode: number | null;
    signal: string | null;
    stderr: string;
    stdout: string;
  }>;
  sleep: (milliseconds: number) => Promise<void>;
  stderr?: WritableStream;
  stat: (path: string) => Promise<StatLike>;
  stdin?: { isTTY?: boolean };
  streamCommand: (
    command: string,
    args: string[],
    options: {
      cwd: string;
      env?: Record<string, string | undefined>;
      stderr: WritableStream;
      stdout: WritableStream;
    },
  ) => Promise<{
    exitCode: number | null;
    signal: string | null;
  }>;
  stdout?: WritableStream;
};

/**
 * Shared kernel of every "may we prompt?" decision: not forced non-interactive,
 * not a CI job, and stdin is a real TTY. Call sites layer their own extras on
 * top (which prompt/confirm dep must exist, --yes semantics).
 */
export function canPromptInteractively(
  deps: Pick<CommandDeps, "env" | "stdin">,
  nonInteractive: boolean,
): boolean {
  return (
    nonInteractive !== true &&
    !isContinuousIntegration(deps.env) &&
    deps.stdin?.isTTY === true
  );
}

/**
 * The kernel plus the stream the question is drawn on. Every prompt in this CLI
 * renders to stderr, so `2>file` with a tty stdin would otherwise block on a
 * question nobody can see.
 */
export function canPromptOnStderr(
  deps: Pick<CommandDeps, "env" | "stderr" | "stdin">,
  nonInteractive: boolean,
): boolean {
  return (
    canPromptInteractively(deps, nonInteractive) &&
    deps.stderr !== undefined &&
    isInteractiveOutput(deps.stderr)
  );
}

/**
 * Checked alongside the tty gates because plenty of runners allocate a
 * terminal: GitHub Actions, GitLab, and CircleCI all set CI, and a job that
 * stops to ask a question hangs until it times out.
 */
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

export function buildApiUrl(serverUrl: string, pathname: string): string {
  const base = assertHttpUrl(serverUrl);
  const normalized = base.endsWith("/") ? base : `${base}/`;
  const url = new URL(pathname.replace(/^\//, ""), normalized);

  return url.toString();
}

/**
 * The request, with a 501 answered by `unavailableMessage`: the server has the
 * route but nothing behind it, which the user should read as one sentence
 * about that server rather than as a failed request. Every other outcome,
 * including other problems, passes through untouched.
 */
export async function withUnavailableFeatureMessage<T>(
  request: Promise<T>,
  unavailableMessage: string,
): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof HttpProblemError && error.responseStatus === 501) {
      throw new ServerFeatureUnavailableError(error, unavailableMessage);
    }

    throw error;
  }
}

/**
 * The request, with a route the server does not have answered by
 * `unsupportedMessage`. A server older than the command answers its route with
 * 404 and the framework's own body, not a problem record; that is reported as a
 * ServerFeatureUnavailableError, so text output prints the one sentence and
 * JSON output carries it as the `error` (`reason: "route_not_found"`). A 404
 * that is a problem record is the route's own answer and passes through, as
 * does every other outcome.
 */
export async function withRequiredServerRoute<T>(
  request: Promise<T>,
  unsupportedMessage: string,
  serverUrl: string,
  requireFrameworkBody = false,
): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof HttpStatusError && error.responseStatus === 404 && (!requireFrameworkBody || error.isMissingRoute())) {
      throw new ServerFeatureUnavailableError(
        new HttpProblemError(
          {
            detail: unsupportedMessage,
            reason: "route_not_found",
            status: 404,
            title: "Not supported by this server",
          },
          404,
          serverUrl,
        ),
        unsupportedMessage,
      );
    }

    throw error;
  }
}

/**
 * Validates a server URL and returns it trimmed. Used both at input time
 * (config set / init / login, to reject before a bad value is stored) and as
 * the last-line defense inside buildApiUrl / buildApiUrlWithQuery, so EVERY path
 * that reaches the API — the `--server-url` flag on any command, the
 * `CODEMAGIC_PATCH_SERVER_URL` env var, a stale stored config — fails with this
 * clear message instead of a bare `Invalid URL` thrown deep inside a request.
 */
export function assertHttpUrl(value: string, label = "Server URL"): string {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError(
      `${label} must start with http:// or https:// (got "${value}").`,
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError(
      `${label} must start with http:// or https:// (got "${value}").`,
    );
  }

  return trimmed;
}

// Matches a non-ASCII or non-printable character, which cannot be placed in an
// HTTP header value. A stray one usually means the token was copied incorrectly
// (e.g. a homoglyph picked up from a chat or PDF), which otherwise surfaces as a
// cryptic "Cannot convert argument to a ByteString" error from fetch.
const NON_HEADER_SAFE_CHARACTER = /[^\x21-\x7e]/;

export function normalizeBearerToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("The access token is empty.");
  }

  if (NON_HEADER_SAFE_CHARACTER.test(trimmed)) {
    throw new ValidationError(
      "The access token contains invalid characters. It looks like it was copied incorrectly — please paste it again.",
    );
  }

  return trimmed;
}

export function buildApiUrlWithQuery(
  serverUrl: string,
  pathname: string,
  query: Record<string, number | string | undefined>,
): string {
  const base = assertHttpUrl(serverUrl);
  const normalized = base.endsWith("/") ? base : `${base}/`;
  const url = new URL(pathname.replace(/^\//, ""), normalized);
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }

  const queryString = params.toString();
  if (queryString.length > 0) {
    url.search = queryString;
  }

  return url.toString();
}

/** The server's query pair for BinaryVersionFilterFlags; unset flags are omitted. */
export function binaryVersionFilterQuery(
  filter: BinaryVersionFilterFlags,
): Record<"binary_version" | "binary_version_prefix", string | undefined> {
  return {
    binary_version: filter.binaryVersion,
    binary_version_prefix: filter.binaryVersionPrefix,
  };
}

export async function ensureReadableFile(
  deps: CommandDeps,
  inputPath: string,
  label: string,
): Promise<string> {
  const resolvedPath = resolve(inputPath);
  let stats: StatLike;

  try {
    stats = await deps.stat(resolvedPath);
  } catch (error) {
    throw new UsageError(
      `${label} file was not found: ${resolvedPath}${formatErrorSuffix(error)}`,
    );
  }

  if (!stats.isFile()) {
    throw new UsageError(`${label} path is not a file: ${resolvedPath}`);
  }

  return resolvedPath;
}

export async function ensureReadableDirectory(
  deps: CommandDeps,
  inputPath: string,
  label: string,
): Promise<string> {
  const resolvedPath = resolve(inputPath);
  let stats: StatLike;

  try {
    stats = await deps.stat(resolvedPath);
  } catch (error) {
    throw new UsageError(
      `${label} directory was not found: ${resolvedPath}${formatErrorSuffix(error)}`,
    );
  }

  if (!stats.isDirectory()) {
    throw new UsageError(`${label} path is not a directory: ${resolvedPath}`);
  }

  return resolvedPath;
}

function formatErrorSuffix(error: unknown): string {
  if (!(error instanceof Error) || error.message.length === 0) {
    return "";
  }

  return ` (${error.message})`;
}
