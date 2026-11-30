export type ProblemDetails = {
  detail?: string;
  status?: number;
  title?: string;
  type?: string;
} & Record<string, unknown>;

export class HttpProblemError extends Error {
  readonly problem: ProblemDetails;
  readonly responseStatus: number;
  readonly serverUrl?: string;

  constructor(
    problem: ProblemDetails,
    responseStatus: number,
    serverUrl?: string,
  ) {
    super(
      typeof problem.title === "string"
        ? problem.title
        : `HTTP problem ${responseStatus}`,
    );
    this.name = "HttpProblemError";
    this.problem = problem;
    this.responseStatus = responseStatus;
    if (serverUrl !== undefined) {
      this.serverUrl = serverUrl;
    }
  }
}

/**
 * A refusal that came after the command changed something outside Patch (a
 * Slack app it created), so signing in and running it again would repeat that.
 */
export class NonReplayableHttpProblemError extends HttpProblemError {
  constructor(problem: ProblemDetails, responseStatus: number, serverUrl?: string) {
    super(problem, responseStatus, serverUrl);
    this.name = "NonReplayableHttpProblemError";
  }
}

/**
 * A 501 for a route this CLI knows: the server has nothing behind it, because
 * it predates the feature or the deployment turned it off. That is one fact
 * about the server, so a person reads it as the one sentence in `message`
 * rather than as a problem record. It stays an HttpProblemError so
 * `--format json` still forwards the server's problem as it came, and the exit
 * code still follows the documented problem mapping.
 */
export class ServerFeatureUnavailableError extends HttpProblemError {
  constructor(source: HttpProblemError, message: string) {
    super(source.problem, source.responseStatus, source.serverUrl);
    this.name = "ServerFeatureUnavailableError";
    this.message = message;
  }
}

/**
 * A registration refused because another build is registered. A person reads
 * `lines` in place of the server's detail; `--format json` keeps the problem.
 */
export class BinaryVersionConflictError extends HttpProblemError {
  readonly lines: readonly string[];

  constructor(source: HttpProblemError, lines: readonly string[]) {
    super(source.problem, source.responseStatus, source.serverUrl);
    this.name = "BinaryVersionConflictError";
    this.lines = lines;
  }
}

/**
 * A metric read the server gave up on (`503`). One sentence: there is nothing
 * in the record a person can act on beyond trying again.
 */
export const METRICS_READ_TIMEOUT_REASON = "metrics_read_timeout";
export const METRICS_READ_TIMEOUT_MESSAGE =
  "The server timed out reading metrics (503). Try again later.";

export function exitCodeForProblemDetails(
  problem: ProblemDetails,
  responseStatus: number,
): number {
  const typeSuffix = getProblemTypeSuffix(problem.type);

  switch (typeSuffix) {
    case "authentication-required":
      return 2;
    case "validation-error":
    case "role-not-supported":
    case "status-transition-conflict":
    case "invalid-status-transition":
      return 3;
    case "account-disabled":
      return 4;
    case "binary-version-conflict":
    case "duplicate-release":
    case "fingerprint-disagreement":
    case "forbidden":
    case "idempotency-mismatch":
    case "last-owner":
    case "not-found":
    case "platform-mismatch":
    case "rate-limited":
    case "release-conflict":
      return 1;
    default:
      return fallbackExitCode(problem.status, responseStatus);
  }
}

export function isProblemDetailsContentType(contentType: string | null): boolean {
  return (
    typeof contentType === "string" &&
    contentType.toLowerCase().includes("application/problem+json")
  );
}

export function getProblemTypeSuffix(type: unknown): string | undefined {
  if (typeof type !== "string" || type === "about:blank") {
    return undefined;
  }

  const normalized = type.replace(/\/+$/, "");
  const slashIndex = normalized.lastIndexOf("/");

  return slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
}

function fallbackExitCode(problemStatus: unknown, responseStatus: number): number {
  const status =
    typeof problemStatus === "number" && Number.isInteger(problemStatus)
      ? problemStatus
      : responseStatus;

  if (status === 401) {
    return 2;
  }

  return 1;
}
