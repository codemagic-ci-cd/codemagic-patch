import { TOKEN_ENV } from "./api";
import { parseCliArgs } from "./args";
import { CLI_NAME } from "./branding";
import {
  type CommandDefinition,
  type FlagValues,
  FORMAT_FLAG,
  readBoolean,
  readRequestedFormat,
  validateDeclaredStringFlags,
} from "./command";
import { canPrompt } from "./confirm";
import { createDefaultDeps, type CliDeps } from "./deps";
import {
  attributeUsageError,
  DeclinedError,
  MissingFlagError,
  NotSignedInError,
  PromptAbortError,
  StoredAuthenticationError,
  UsageError,
  ValidationError,
  type PromptableFlag,
} from "./errors";
import { renderHelp } from "./help";
import {
  formatUsingLine,
  resolveMissingFlag,
  stripTokenOption,
  type ResolvedAnswers,
} from "./interactiveFlags";
import { executeLogin, rememberPromptedLoginServer } from "./login";
import {
  type OutputFormat,
  renderProblemDetails,
  selectOutputFormat,
  writeLine,
} from "./output";
import {
  BinaryVersionConflictError,
  exitCodeForProblemDetails,
  getProblemTypeSuffix,
  HttpProblemError,
  METRICS_READ_TIMEOUT_MESSAGE,
  METRICS_READ_TIMEOUT_REASON,
  ServerFeatureUnavailableError,
} from "./problem-details";
import { commandName } from "./registry";
import { renderOutput } from "./render";
import { withServerProblemHint } from "./serverProblemHints";
import type { ServerUpdateInfo } from "@codemagic/patch-shared";
import { writeGitHubStarNotice } from "./starNotice";
import { writeServerUpdateNotice, writeUpdateNotice } from "./updateNotice";
import { getCliVersion } from "./version";

/** Runs one command line and returns the process exit code. Never throws. */
export async function runCli(
  argv: string[],
  deps: CliDeps = createDefaultDeps(),
): Promise<number> {
  let observedServerUpdate: ServerUpdateInfo | null = null;
  const observedDeps: CliDeps = {
    ...deps,
    onServerUpdate: (update) => {
      observedServerUpdate = update;
      deps.onServerUpdate?.(update);
    },
  };

  const exitCode = await runCommandLine(argv, observedDeps);
  const jsonRequested = argv.some((arg, index) => isJsonFormat(arg, argv[index + 1]));
  // After the command's own output, whatever it exited with: an out-of-date CLI or
  // server is one of the reasons a command fails.
  writeUpdateNotice(observedDeps, jsonRequested);
  writeServerUpdateNotice(observedDeps, jsonRequested, observedServerUpdate);
  return exitCode;
}

/** `--format json` or `--format=json`, the two spellings `parseArgs` takes. */
function writeJson(stream: CliDeps["stdout"], value: unknown): void {
  stream.write(`${JSON.stringify(value, null, 2)}\n`);
}

function isJsonFormat(arg: string, next: string | undefined): boolean {
  return arg === "--format=json" || (arg === "--format" && next === "json");
}

async function runCommandLine(argv: string[], deps: CliDeps): Promise<number> {
  try {
    const parsed = parseCliArgs(argv);

    switch (parsed.kind) {
      case "help":
        deps.stdout.write(renderHelp(parsed.topic));
        return 0;
      case "version":
        writeLine(deps.stdout, getCliVersion());
        return 0;
      case "command": {
        // The one output boundary: the format is resolved before the command runs,
        // and its failures are reported in it. A bad --format is a usage error
        // raised here, before the command has changed any state, and is reported
        // as text.
        let format: OutputFormat = "text";
        try {
          format = resolveOutputFormat(parsed.definition, parsed.values, deps);
          validateDeclaredStringFlags(parsed.definition, parsed.values);
          return await runCommand(argv, parsed.definition, parsed.values, format, deps);
        } catch (error) {
          // A usage error the command itself raised (a flag it reads, a bundle
          // it rejects) is as much its own as a flag the parser rejected.
          attributeUsageError(error, commandName(parsed.definition));
          return reportError(error, deps, format);
        }
      }
    }
  } catch (error) {
    return reportError(error, deps, "text");
  }
}

/**
 * The format the result, and a server or stored-credential failure, is printed in.
 * A command without `--format` (`login`, `logout`) is always text.
 */
function resolveOutputFormat(
  definition: CommandDefinition,
  values: FlagValues,
  deps: CliDeps,
): OutputFormat {
  return definition.flags.includes(FORMAT_FLAG)
    ? selectOutputFormat(readRequestedFormat(values), deps.stdout)
    : "text";
}

function isMachineOutputRun(
  definition: CommandDefinition,
  format: OutputFormat,
  deps: CliDeps,
): boolean {
  if (format === "json") {
    return true;
  }

  // Commands without `--format` (login, logout) still suppress interactive flag
  // resolution when stdout is piped, matching cmpatch's machine-output rule.
  return !definition.flags.includes(FORMAT_FLAG) && deps.stdout.isTTY !== true;
}

async function runCommand(
  argv: string[],
  definition: CommandDefinition,
  values: FlagValues,
  format: OutputFormat,
  deps: CliDeps,
): Promise<number> {
  const cmd = commandName(definition);
  const nonInteractive = readBoolean(values, "non-interactive");
  const declinesInteraction = nonInteractive || readBoolean(values, "yes");
  const machineOutput = isMachineOutputRun(definition, format, deps);
  const canResolve =
    !declinesInteraction &&
    !machineOutput &&
    canPrompt(deps, false) &&
    deps.prompt !== undefined;
  const canOfferLogin =
    canResolve && cmd !== "login" && cmd !== "logout";

  let currentValues: FlagValues = { ...values };
  let replayArgv: string[] = [...argv];
  const resolvedAnswers: ResolvedAnswers = {};
  const asked = new Set<PromptableFlag>();
  let announced = false;
  let signedIn = false;

  const announceResolvedFlags = (): void => {
    if (announced) {
      return;
    }
    const line = formatUsingLine(replayArgv, resolvedAnswers);
    if (line !== null) {
      writeLine(deps.stderr, line);
    }
    announced = true;
  };

  // Withdraw `prompt` from execution whenever resolution is disallowed so
  // optional interactive prompts (such as `--rollout-percentage`) fall back to
  // their deterministic defaults instead of throwing MissingFlagError. `login`
  // keeps its own prompt when interactive.
  const runDeps: CliDeps = {
    ...deps,
    announceResolvedFlags,
    prompt:
      cmd === "login"
        ? !machineOutput && canPrompt(deps, nonInteractive)
          ? deps.prompt
          : undefined
        : canResolve
          ? deps.prompt
          : undefined,
  };

  for (;;) {
    try {
      const output = await definition.run(currentValues, runDeps);
      const promptedServerUrl = resolvedAnswers["server-url"];
      if (
        cmd === "login" &&
        typeof promptedServerUrl === "string" &&
        promptedServerUrl.length > 0
      ) {
        await rememberPromptedLoginServer(deps, promptedServerUrl);
      }
      announceResolvedFlags();
      if (output !== undefined) {
        deps.stdout.write(renderOutput(output, format));
      }
      const exitCode =
        output !== undefined && (output.kind === "report" || output.kind === "record")
          ? (output.exitCode ?? 0)
          : 0;
      if (
        exitCode === 0 &&
        cmd === "release create" &&
        !readBoolean(currentValues, "dry-run")
      ) {
        writeGitHubStarNotice(deps, format === "json");
      }
      return exitCode;
    } catch (error) {
      if (
        error instanceof MissingFlagError &&
        canResolve &&
        !asked.has(error.flag)
      ) {
        asked.add(error.flag);
        try {
          const round = await resolveMissingFlag({
            definition,
            deps: runDeps,
            error,
            values: currentValues,
          });
          if (Object.keys(round).length === 0) {
            announceResolvedFlags();
            throw error;
          }
          Object.assign(resolvedAnswers, round);
          Object.assign(currentValues, round);
          continue;
        } catch (resolutionError) {
          if (!signedIn && canOfferLogin) {
            const authServerUrl = extractOfferableAuthServerUrl(resolutionError);
            if (authServerUrl !== null) {
              const outcome = await offerInteractiveLogin(
                resolutionError,
                authServerUrl,
                cmd,
                deps,
                format,
              );
              if (outcome === "signed-in") {
                signedIn = true;
                delete currentValues.token;
                replayArgv = stripTokenOption(replayArgv);
                asked.delete(error.flag);
                continue;
              }
              return outcome;
            }
          }
          announceResolvedFlags();
          throw resolutionError;
        }
      }

      if (!signedIn && canOfferLogin) {
        const authServerUrl = extractOfferableAuthServerUrl(error);
        if (authServerUrl !== null) {
          const outcome = await offerInteractiveLogin(
            error,
            authServerUrl,
            cmd,
            deps,
            format,
          );
          if (outcome === "signed-in") {
            signedIn = true;
            delete currentValues.token;
            replayArgv = stripTokenOption(replayArgv);
            continue;
          }
          return outcome;
        }
      }

      announceResolvedFlags();
      throw error;
    }
  }
}

function extractOfferableAuthServerUrl(error: unknown): string | null {
  if (error instanceof NotSignedInError || error instanceof StoredAuthenticationError) {
    return error.serverUrl;
  }

  if (
    error instanceof HttpProblemError &&
    error.serverUrl !== undefined &&
    getProblemTypeSuffix(error.problem.type) === "authentication-required"
  ) {
    return error.serverUrl;
  }

  return null;
}

async function offerInteractiveLogin(
  error: unknown,
  serverUrl: string,
  cmd: string,
  deps: CliDeps,
  format: OutputFormat,
): Promise<"signed-in" | number> {
  attributeUsageError(error, cmd);
  const exitCode = reportError(error, deps, format);

  if ((deps.env[TOKEN_ENV] ?? "").trim().length > 0) {
    writeLine(
      deps.stderr,
      `Note: ${TOKEN_ENV} is set and takes precedence over stored credentials. Update or unset it, then re-run.`,
    );
    return exitCode;
  }

  let confirmed: boolean;
  try {
    confirmed = await deps.confirm(`Sign in to ${serverUrl} now?`, {
      initial: true,
    });
  } catch (confirmError) {
    if (confirmError instanceof PromptAbortError) {
      writeLine(deps.stderr, confirmError.message);
      return 130;
    }
    throw confirmError;
  }

  if (!confirmed) {
    return exitCode;
  }

  try {
    await executeLogin(
      { noBrowser: false, nonInteractive: false, serverUrl },
      deps,
    );
    return "signed-in";
  } catch (loginError) {
    return reportError(loginError, deps, format);
  }
}

// Exit codes are `cmpatch`'s (cli/README.md › Exit codes), so CI logic written
// for one CLI holds for the other, and so is the error output: under json, a
// server problem and a rejected stored credential are `{ "error": … }` on stdout
// (cli-capacitor-tech-spec › Error output); every other failure is stderr text
// with an empty stdout.
function reportError(error: unknown, deps: CliDeps, format: OutputFormat): number {
  if (format === "json") {
    if (error instanceof StoredAuthenticationError) {
      writeJson(deps.stdout, { error: error.toJson() });
      return 3;
    }

    if (error instanceof HttpProblemError) {
      // The server's record as it came, with the remedy text output prints.
      writeJson(deps.stdout, { error: withServerProblemHint(error.problem) });
      return exitCodeForProblemDetails(error.problem, error.responseStatus);
    }
  }

  if (error instanceof PromptAbortError) {
    writeLine(deps.stderr, error.message);
    return 130;
  }

  if (error instanceof DeclinedError) {
    writeLine(deps.stderr, error.message);
    return 1;
  }

  if (error instanceof UsageError) {
    writeLine(deps.stderr, `Error: ${error.message}`);
    // The command's own help lists the flags it takes; the root listing does not.
    // Only an error from before a command resolved (unknown command, a group
    // without its subcommand) sends the reader to the listing.
    writeLine(
      deps.stderr,
      error.command === undefined
        ? `Run \`${CLI_NAME} --help\` for usage.`
        : `Run \`${CLI_NAME} ${error.command} --help\` for usage.`,
    );
    return 2;
  }

  if (error instanceof ValidationError) {
    writeLine(deps.stderr, `Error: ${error.message}`);
    return 3;
  }

  if (error instanceof HttpProblemError) {
    writeLine(
      deps.stderr,
      error instanceof ServerFeatureUnavailableError
        ? `Error: ${error.message}`
        : error.problem.reason === METRICS_READ_TIMEOUT_REASON
          ? `Error: ${METRICS_READ_TIMEOUT_MESSAGE}`
          : renderProblemDetails(
              withServerProblemHint(error.problem),
              error instanceof BinaryVersionConflictError ? error.lines : undefined,
            ),
    );
    if (error.serverUrl !== undefined) {
      writeLine(deps.stderr, `server: ${error.serverUrl}`);
    }
    return exitCodeForProblemDetails(error.problem, error.responseStatus);
  }

  writeLine(
    deps.stderr,
    `Error: ${error instanceof Error ? error.message : String(error)}`,
  );
  return 1;
}
