import { parseCliArgs } from "./args";
import { CLI_NAME } from "./branding";
import {
  type CommandDefinition,
  type FlagValues,
  FORMAT_FLAG,
  readRequestedFormat,
} from "./command";
import { createDefaultDeps, type CliDeps } from "./deps";
import {
  attributeUsageError,
  DeclinedError,
  PromptAbortError,
  StoredAuthenticationError,
  UsageError,
  ValidationError,
} from "./errors";
import { renderHelp } from "./help";
import {
  type OutputFormat,
  renderProblemDetails,
  selectOutputFormat,
  writeLine,
} from "./output";
import {
  BinaryVersionConflictError,
  exitCodeForProblemDetails,
  HttpProblemError,
  METRICS_READ_TIMEOUT_MESSAGE,
  METRICS_READ_TIMEOUT_REASON,
  ServerFeatureUnavailableError,
} from "./problem-details";
import { commandName } from "./registry";
import { renderOutput } from "./render";
import { withServerProblemHint } from "./serverProblemHints";
import { writeUpdateNotice } from "./updateNotice";
import { getCliVersion } from "./version";

/** Runs one command line and returns the process exit code. Never throws. */
export async function runCli(
  argv: string[],
  deps: CliDeps = createDefaultDeps(),
): Promise<number> {
  const exitCode = await runCommandLine(argv, deps);
  // After the command's own output, whatever it exited with: an out-of-date CLI is
  // one of the reasons a command fails.
  writeUpdateNotice(deps, argv.some((arg, index) => isJsonFormat(arg, argv[index + 1])));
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
          return await runCommand(parsed.definition, parsed.values, format, deps);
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

async function runCommand(
  definition: CommandDefinition,
  values: FlagValues,
  format: OutputFormat,
  deps: CliDeps,
): Promise<number> {
  const output = await definition.run(values, deps);
  if (output !== undefined) {
    deps.stdout.write(renderOutput(output, format));
  }
  return output !== undefined && (output.kind === "report" || output.kind === "record") ? (output.exitCode ?? 0) : 0;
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
