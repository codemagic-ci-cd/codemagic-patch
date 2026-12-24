import { homedir } from "node:os";
import { stat } from "node:fs/promises";
import { join } from "node:path";

import { PRODUCT_NAME, SOURCE_REPO_URL } from "../branding";
import {
  loadCliConfig,
  loadProjectConfig,
  saveCliConfig,
  type CliConfig,
} from "../configStore";
import { resolveEffectiveContext, resolveProjectRoot } from "../localContext";
import { writeMessage } from "../notice";
import {
  createPalette,
  isInteractiveWritable,
  PLAIN_PALETTE,
  writeLine,
  type Palette,
} from "../output";
import { createProgress, type Progress } from "../progress";
import type { PromptFn } from "../prompt";
import { pairedSshInvocation, runRemoteScript } from "../remoteExec";
import type { RemoteMilestone } from "../remoteOutput";
import { describeBackupCoverage, type BackupCoverage } from "../selfhostCopy";
import {
  renderSshTargetIntro,
  renderSshUserHint,
} from "../selfhostSetupCopy";
import { pairWithHost, type PairingRecovery } from "../selfhostPairing";
import {
  DEFAULT_REMOTE_CHECKOUT,
  probeRemoteHost,
  type RemoteHostFacts,
} from "../selfhostRemote";
import {
  resolveExplicitSshTarget,
  resolveSelfhostTarget,
  selfhostMappingKey,
  withSelfhostMapping,
  type SelfhostTarget,
  type SelfhostTargetResolution,
} from "../selfhostTarget";
import { RemoteScriptFailure, runRenderedScript } from "./scriptRunner";
import { canPromptOnStderr, DeclinedError, UsageError, type CommandDeps } from "./shared";

export { RemoteScriptFailure };

/** The documented one-liner, printed wherever a host turns out to have nothing installed. */
export const INSTALL_ONE_LINER = `ssh -t user@vps 'git clone ${SOURCE_REPO_URL} && cd codemagic-patch && scripts/selfhost/install.sh'`;

// The shared flag parser rejects positional SSH targets.

export type FlagShape = Readonly<Record<string, "boolean" | "value">>;

export type ParsedArgs = {
  flags: Record<string, string | true>;
  positionals: string[];
};

export function parseArgs(argv: readonly string[], shape: FlagShape): ParsedArgs {
  const flags: Record<string, string | true> = {};
  const positionals: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";

    if (!argument.startsWith("--")) {
      positionals.push(argument);
      continue;
    }

    const equals = argument.indexOf("=");
    const name = equals === -1 ? argument : argument.slice(0, equals);
    const kind = shape[name];

    if (kind === undefined) {
      throw new UsageError(`Unknown flag: ${name}`);
    }

    if (kind === "boolean") {
      if (equals !== -1) {
        throw new UsageError(`${name} does not take a value`);
      }

      flags[name] = true;
      continue;
    }

    const value =
      equals === -1 ? argv[(index += 1)] : argument.slice(equals + 1);
    if (value === undefined || value.length === 0) {
      throw new UsageError(`${name} requires a value`);
    }

    flags[name] = value;
  }

  return { flags, positionals };
}

export const COMMON_FLAGS = {
  "--non-interactive": "boolean",
  "--ssh-key": "value",
} as const satisfies FlagShape;

/**
 * An ssh target is recognised by its `@`. `restore` accepts two positionals
 * and this is what tells them apart without a flag the plan never asked for;
 * `upgrade` and `backup` take one, so an alias from `~/.ssh/config` works
 * there too.
 */
export function looksLikeSshTarget(value: string): boolean {
  return value.includes("@");
}

export function readStringFlag(
  parsed: ParsedArgs,
  name: string,
): string | undefined {
  const value = parsed.flags[name];
  return typeof value === "string" ? value : undefined;
}

export function readBooleanFlag(parsed: ParsedArgs, name: string): boolean {
  return parsed.flags[name] === true;
}

export type SelfhostSession = {
  dnsSetup?: import("../providers/dns").DnsRecordWriter;
  coverage: BackupCoverage;
  facts: RemoteHostFacts;
  identityFile: string;
  progress: Progress;
  /**
   * The checkout the scripts run from. For `install` on a host with no
   * checkout yet this is where the clone is *going* to land, so the caller
   * clones before it runs anything; `facts.checkoutPath` stays null and is the
   * honest record of what was actually found.
   */
  remotePath: string;
  serverUrl: string | null;
  sshTarget: string;
};

export type SelfhostSessionMode = "install" | "maintenance";

/**
 * Which recorded server a maintenance command acts on, before anything
 * connects: an explicit `user@vps` always wins; otherwise the effective
 * server URL, resolved exactly as every other command resolves it (env →
 * project config → user config). A project that pins a server must steer the
 * destructive commands too, and the shared resolver also treats an empty env
 * var as unset instead of as a URL.
 */
export type CommandTarget = {
  config: CliConfig;
  recorded: SelfhostTargetResolution;
  serverUrl: string | undefined;
};

export async function resolveCommandTarget(
  deps: CommandDeps,
  sshTarget: string | undefined,
): Promise<CommandTarget> {
  const config = await loadCliConfig({ env: deps.env });
  const projectRoot = resolveProjectRoot([]);
  const projectConfig = await loadProjectConfig(projectRoot);
  const serverUrl = resolveEffectiveContext(
    deps.env,
    config,
    projectConfig,
    projectRoot,
  ).serverUrl?.value;

  const recorded = resolveSelfhostTarget({
    config,
    ...(sshTarget !== undefined ? { explicitTarget: sshTarget } : {}),
    ...(sshTarget === undefined && serverUrl !== undefined ? { serverUrl } : {}),
  });
  return { config, recorded, serverUrl };
}

export async function openSession(
  deps: CommandDeps,
  input: {
    label: string;
    /**
     * `"install"` skips the two "nothing is installed here" refusals — an
     * empty host is the normal starting point there, not an error — and asks
     * the probe for the host survey in the same round trip.
     */
    mode?: SelfhostSessionMode;
    parsed: ParsedArgs;
    /**
     * A step tree the caller already opened, for a command that has things to
     * say before the ssh questions. Owned here from the moment it is handed
     * over until the session is returned, exactly as one created here is.
     */
    progress?: Progress;
    /**
     * Install mode only: what to do when the target came from this machine's
     * records rather than from the command line. `"ask-new"` asks for a host
     * outright — the caller knows the recorded one is not the one wanted —
     * and `"offer"` puts the recorded host up as a choice next to a new one.
     * Unset keeps the recorded host, as the recovery edges must.
     */
    recordedTarget?: RecordedTargetPolicy;
    /** Where the checkout should be, when the caller pins one. */
    remotePath?: string;
    /** What `resolveCommandTarget` already returned for this run, so it is not resolved twice. */
    resolved?: CommandTarget;
    sshTarget?: string;
  },
): Promise<SelfhostSession> {
  const mode = input.mode ?? "maintenance";
  const { config, recorded, serverUrl } = input.resolved ?? await resolveCommandTarget(deps, input.sshTarget);

  // A server URL recorded as Fly (or as a kind a newer CLI wrote) has no ssh
  // host to pair with. An install is about a new ssh host anyway, so that
  // record is simply not a host to offer. upgrade, backup and restore send a
  // Fly record to flyctl before they open a session, so for them this is a
  // guard; an unknown kind is one nothing here can act on.
  if (recorded.kind === "resolved-fly" || recorded.kind === "unsupported") {
    if (mode !== "install") {
      throw new UsageError(
        recorded.kind === "resolved-fly"
          ? `${recorded.target.serverUrl} was installed on Fly.io, which ${input.label} reaches through flyctl, not an ssh session.`
          : `${recorded.serverUrl} is recorded on this machine as a "${recorded.recordedKind}" server, which this version of cmpatch does not support. Update cmpatch, or pass the server's address directly: ${input.label} user@vps`,
      );
    }
  }
  let resolution: Exclude<
    SelfhostTargetResolution,
    { kind: "resolved-fly" } | { kind: "unsupported" }
  > =
    recorded.kind === "resolved-fly" || recorded.kind === "unsupported"
      ? { kind: "unpaired" }
      : recorded;

  // A first install may have no target yet. Prompt only if the existing configuration cannot
  // resolve one.
  if (resolution.kind === "unpaired" && mode === "install") {
    const asked = await askSshTarget(deps, input.parsed);
    if (asked !== null) {
      resolution = resolveExplicitSshTarget(config, asked);
    }
  }

  // A recorded host is where the *known* server lives, and an install is the
  // one command whose whole point may be a different host. Resolving it
  // silently sent "install a second server" to the first one, which answered
  // that it was already installed. Only a target the records supplied is
  // questioned: one typed on the command line is the answer already.
  if (
    mode === "install" &&
    resolution.kind === "resolved" &&
    resolution.source !== "argument" &&
    input.recordedTarget !== undefined
  ) {
    const asked = await chooseInstallTarget(
      deps,
      input.parsed,
      resolution.target,
      input.recordedTarget,
    );
    if (asked !== null) {
      resolution = resolveExplicitSshTarget(config, asked);
    }
  }

  if (resolution.kind === "ambiguous") {
    throw new UsageError(
      [
        `Several self-hosted servers are set up on this machine, so ${input.label} does not know which one you mean:`,
        ...resolution.serverUrls.map((url) => `  ${url}`),
        "",
        "Name one with `cmpatch config set server-url <url>`, or pass the server's address directly: cmpatch selfhost <command> user@vps",
      ].join("\n"),
    );
  }

  if (resolution.kind === "unpaired") {
    throw new UsageError(
      [
        serverUrl === undefined
          ? "No self-hosted server is set up on this machine yet."
          : `No self-hosted server is set up here for ${serverUrl}.`,
        "",
        mode === "install"
          ? "Pass the address of the server to install onto:"
          : "Pass the server's address to connect for the first time:",
        mode === "install"
          ? "  cmpatch selfhost install user@vps"
          : "  cmpatch selfhost <command> user@vps",
      ].join("\n"),
    );
  }

  const progress =
    input.progress ??
    createProgress({
      label: input.label,
      ...(deps.stderr !== undefined ? { stderr: deps.stderr } : {}),
    });

  // Until the session (and with it the progress display) is handed to the
  // caller, this function owns it: progress.ts's contract is that stop/fail is
  // reached on every exit path, and an error escaping here would otherwise
  // leave the spinner animating over the error message with nobody holding a
  // reference to stop it.
  try {
    const askRecovery = createRecoveryPrompt(deps, input.parsed);
    const pairing = await pairWithHost(
      {
        ...(askRecovery !== undefined ? { askRecovery } : {}),
        env: deps.env,
        now: deps.now,
        palette: paletteFor(deps),
        progress,
        runProcess: deps.runProcess,
        sleep: deps.sleep,
        writeNotice: (message) => {
          if (deps.stderr === undefined) {
            return;
          }

          // The guide line spaces its own paragraphs; the blank lines are for
          // a log, where a diagnosis would otherwise run into the step lines.
          if (isInteractiveWritable(deps.stderr)) {
            writeMessage(deps.stderr, message);
            return;
          }

          writeLine(deps.stderr, `\n${message}\n`);
        },
      },
      {
        ...(readStringFlag(input.parsed, "--ssh-key") !== undefined
          ? { bootstrapIdentityFile: readStringFlag(input.parsed, "--ssh-key") }
          : {}),
        sshTarget: resolution.target.sshTarget,
      },
    );

    progress.write("reading the server");
    // Pairing can end on a different address than it started on: its recovery
    // chooser corrects a mistyped `user@host` in place rather than making the
    // user restart the wizard. Everything resolved for the old address — a
    // recorded checkout path, the URL it was stored under — describes a host
    // this run never reached, so it is looked up again for the one that
    // actually connected.
    const pairedTarget =
      pairing.sshTarget === resolution.target.sshTarget
        ? resolution.target
        : knownTargetFor(config, pairing.sshTarget);

    const remotePathHint = input.remotePath ?? pairedTarget.remotePath;
    const facts = await probeRemoteHost({
      identityFile: pairing.identityFile,
      ...(remotePathHint !== undefined ? { remotePath: remotePathHint } : {}),
      runProcess: deps.runProcess,
      ...(mode === "install" ? { scope: "install" as const } : {}),
      sshTarget: pairing.sshTarget,
    });

    if (mode !== "install" && facts.checkoutPath === null) {
      throw new UsageError(
        [
          `${pairing.sshTarget} has no ${PRODUCT_NAME} installation: there is no checkout at ${
            pairedTarget.remotePath ?? `${facts.home}/codemagic-patch`
          }.`,
          "",
          "Install one first:",
          `  ${INSTALL_ONE_LINER}`,
        ].join("\n"),
      );
    }

    if (mode !== "install" && !facts.envFilePresent) {
      throw new UsageError(
        `${pairing.sshTarget} has a checkout at ${facts.checkoutPath} but no .env.selfhost, so nothing is installed there yet. Run the installer on the server first:\n  ${INSTALL_ONE_LINER}`,
      );
    }

    // The server's own SERVER_URL is what keys the mapping, so a command
    // invoked with a bare `user@vps` from a second machine still records its
    // pairing under the right URL instead of leaving the host unrecorded.
    const recordedUrl = facts.serverUrl ?? pairedTarget.serverUrl ?? null;
    // Only a checkout that exists is worth recording; an install still to
    // clone one would otherwise write a path nothing is at yet.
    if (recordedUrl !== null && facts.checkoutPath !== null) {
      // Pairing can take minutes. Reload before saving to preserve concurrent writes while
      // keeping the host this run actually reached.
      const current = await loadCliConfig({ env: deps.env });
      const next = withSelfhostMapping(current, recordedUrl, {
        identityFile: pairing.identityFile,
        remotePath: facts.checkoutPath,
        sshTarget: pairing.sshTarget,
      });
      // Skipped when nothing changed — the common case for every run after the
      // first. The load normalizes the file, so an unconditional write-back
      // would also make every run re-materialize that normalized view.
      const key = selfhostMappingKey(recordedUrl);
      if (
        JSON.stringify(current.selfhost?.[key]) !==
        JSON.stringify(next.selfhost?.[key])
      ) {
        await saveCliConfig(next, { env: deps.env });
      }
    }

    return {
      coverage: describeBackupCoverage(facts),
      facts,
      identityFile: pairing.identityFile,
      progress,
      remotePath:
        facts.checkoutPath ??
        remotePathHint ??
        `${facts.home}/${DEFAULT_REMOTE_CHECKOUT}`,
      serverUrl: recordedUrl,
      sshTarget: pairing.sshTarget,
    };
  } catch (error) {
    progress.fail();
    throw error;
  }
}

export async function runSelfhostScript(
  deps: CommandDeps,
  session: SelfhostSession,
  input: {
    args: readonly string[];
    env?: Record<string, string>;
    /** Extra lines for the Ctrl+C notice, after the standard ones. */
    interruptNotes?: readonly string[];
    milestones: readonly RemoteMilestone[];
    name: string;
    /** Sees every chunk of the script's output, beside the renderer. */
    onOutput?: (chunk: string) => void;
    script: string;
  },
): Promise<void> {
  await runRenderedScript(deps, {
    // The remote command is not touched on Ctrl+C: the ssh child is left to
    // the OS, and whether the script survives the disconnect is not something
    // this side can promise either way — hence "may".
    interruptNotice: (logPath) => [
      `${input.script} may still be running on ${session.sshTarget}.`,
      ...(logPath !== undefined ? [`Full log: ${logPath}`] : []),
      ...(input.name === "install"
        ? [
            "Run the same command again to continue from where this install stopped.",
          ]
        : []),
      ...(input.interruptNotes ?? []),
    ],
    launch: (onOutput) =>
      runRemoteScript({
        command: [
          `${session.remotePath}/scripts/selfhost/${input.script}`,
          ...input.args,
        ],
        connection: pairedSshInvocation(session.sshTarget, session.identityFile),
        cwd: session.remotePath,
        ...(input.env !== undefined ? { env: input.env } : {}),
        onOutput: (chunk) => {
          input.onOutput?.(chunk);
          onOutput(chunk);
        },
        runProcess: deps.runProcess,
      }),
    milestones: input.milestones,
    name: input.name,
    progress: session.progress,
  });
}

export function takeSingleTarget(
  parsed: ParsedArgs,
  subcommand: string,
): string | undefined {
  if (parsed.positionals.length > 1) {
    throw new UsageError(
      `Usage: cmpatch selfhost ${subcommand} [flags] [user@vps]`,
    );
  }

  return parsed.positionals[0];
}

/**
 * Prompts render on stderr, so a run whose stderr is redirected must not stop
 * on a question nobody can see — the same gate every other guided command uses.
 */
export function canAsk(deps: CommandDeps, parsed: ParsedArgs): boolean {
  return (
    canPromptOnStderr(deps, readBooleanFlag(parsed, "--non-interactive")) &&
    deps.confirm !== undefined
  );
}

/**
 * What the config already knows about an ssh address, or nothing but the
 * address itself. Total where `resolveSelfhostTarget` is a union: an explicit
 * address always resolves, and a host nothing has been recorded for is a
 * perfectly good answer rather than a case to handle.
 */
function knownTargetFor(config: CliConfig, sshTarget: string): SelfhostTarget {
  return resolveExplicitSshTarget(config, sshTarget).target;
}

export type RecordedTargetPolicy = "ask-new" | "offer";

/**
 * The host to install onto when this machine already records one. Returns the
 * address to use instead, or null to keep the recorded host — which is also
 * the answer when nothing can be asked, so a scripted run keeps resolving as
 * it always did.
 */
async function chooseInstallTarget(
  deps: CommandDeps,
  parsed: ParsedArgs,
  recorded: SelfhostTarget,
  policy: RecordedTargetPolicy,
): Promise<string | null> {
  const prompt = deps.prompt;
  if (prompt === undefined || !canAsk(deps, parsed)) {
    return null;
  }

  // init's menu offered the known server on the row above "install", so a
  // user who reached here has already declined it; asking which host again
  // would be asking a question they just answered.
  if (policy === "ask-new") {
    return askSshTarget(deps, parsed);
  }

  const known =
    recorded.serverUrl === undefined
      ? recorded.sshTarget
      : `${recorded.sshTarget} (the server at ${recorded.serverUrl})`;
  const answer = await prompt({
    choices: [
      { title: `Continue on ${known}`, value: "known" },
      { title: "Install onto a different host", value: "new" },
    ],
    message: "Which host should this install target?",
    type: "select",
  });
  const value = Array.isArray(answer) ? answer[0] : answer;
  return value === "new" ? askSshTarget(deps, parsed) : null;
}

async function askSshTarget(
  deps: CommandDeps,
  parsed: ParsedArgs,
): Promise<string | null> {
  const prompt = deps.prompt;
  if (prompt === undefined || !canAsk(deps, parsed)) {
    return null;
  }

  writeNotice(deps, renderSshTargetIntro());

  let host: string;
  for (;;) {
    const answer = String(
      await prompt({
        message: "Server address (public IP or hostname)",
        type: "text",
      }),
    ).trim();

    if (answer.includes("@")) {
      const problem = sshTargetProblem(answer);
      if (problem === null) {
        return answer;
      }
      writeNotice(deps, problem);
      continue;
    }

    const problem = sshHostProblem(answer);
    if (problem === null) {
      host = answer;
      break;
    }
    writeNotice(deps, problem);
  }

  writeNotice(deps, renderSshUserHint());

  for (;;) {
    const answer = String(
      await prompt({ message: "SSH user", type: "text" }),
    ).trim();

    const problem = sshUserProblem(answer);
    if (problem === null) {
      return `${answer}@${host}`;
    }

    writeNotice(deps, problem);
  }
}

/**
 * What is wrong with a typed server address, or null when nothing is. The one
 * mistake worth catching is the whole `ssh …` command line pasted out of a
 * provider's console; a bare hostname is exactly what this question wants, and
 * a `~/.ssh/config` alias is a legitimate answer no grammar can tell from a
 * typo.
 */
function sshHostProblem(value: string): string | null {
  if (/\s/u.test(value)) {
    return "That looks like a whole command rather than an address. Paste just the server's IP address or hostname (for example 203.0.113.7), and use --ssh-key for a key file.";
  }

  return null;
}

/** What is wrong with a typed login account, or null when nothing is. */
function sshUserProblem(value: string): string | null {
  if (/[\s@]/u.test(value)) {
    return "Just the account name, without the server address — for example root or ubuntu.";
  }

  return null;
}

/** Prompt validation is stricter than the heuristic used to classify positional arguments. */
function sshTargetProblem(value: string): string | null {
  const example = "for example root@203.0.113.7 or ubuntu@my-server.example.com";

  if (/\s/u.test(value)) {
    return `That looks like a whole command rather than an address. Paste just the part after \`ssh\` (${example}), and use --ssh-key for a key file.`;
  }

  const separator = value.lastIndexOf("@");
  if (separator < 0) {
    return `${value} is missing the user it should connect as — ${example}.`;
  }

  if (separator === 0) {
    return `${value} is missing the user before the @ — ${example}.`;
  }

  if (separator === value.length - 1) {
    return `${value} is missing the server address after the @ — ${example}.`;
  }

  return null;
}

/**
 * Offer recovery options after both automatic attempts fail. A failed probe alone cannot
 * identify which credentials the user has.
 */
function createRecoveryPrompt(
  deps: CommandDeps,
  parsed: ParsedArgs,
): ((context: { sshTarget: string }) => Promise<PairingRecovery>) | undefined {
  const prompt = deps.prompt;
  if (
    prompt === undefined ||
    !canPromptOnStderr(deps, readBooleanFlag(parsed, "--non-interactive"))
  ) {
    return undefined;
  }

  return async ({ sshTarget }) => {
    for (;;) {
      const choice = await prompt({
        choices: [
          {
            title: "Use a private key file (a .pem downloaded from AWS, for example)",
            value: "key-file",
          },
          { title: "Retry with an SSH password", value: "password-retry" },
          { title: "Use my provider's browser console", value: "console" },
          {
            title: "Change the SSH user or server address",
            value: "change-target",
          },
        ],
        message: "How would you like to connect?",
        type: "select",
      });

      if (choice === "password-retry") {
        return { kind: "password-retry" };
      }

      if (choice === "console") {
        return { kind: "console" };
      }

      if (choice === "key-file") {
        const path = await askKeyFilePath(deps, prompt);
        if (path !== null) {
          return { kind: "key-file", path };
        }

        continue;
      }

      const corrected = await askCorrectedTarget(deps, prompt, sshTarget);
      if (corrected !== null) {
        return { kind: "change-target", sshTarget: corrected };
      }
    }
  };
}

/**
 * A key file's path, or null to go back to the chooser — which an empty answer
 * means, because a user who picks this and then remembers the `.pem` is on
 * another machine must not be trapped in a question whose only other exit is
 * Ctrl+C.
 */
async function askKeyFilePath(
  deps: CommandDeps,
  prompt: PromptFn,
): Promise<string | null> {
  for (;;) {
    const answer = await prompt({
      message: "Path to the key file, or empty to go back",
      optional: true,
      type: "text",
    });

    const path = expandLeadingTilde(
      (typeof answer === "string" ? answer : (answer[0] ?? "")).trim(),
    );

    if (path.length === 0) {
      return null;
    }

    // Checked here rather than left to ssh: a typo'd path would otherwise
    // surface as "couldn't connect", steering the user away from a key that
    // would have worked.
    try {
      await stat(path);
      return path;
    } catch {
      writeNotice(deps, `There is no file at ${path}.`);
    }
  }
}

/**
 * An unchanged address returns to the chooser to avoid repeating the same failed connection
 * attempts.
 */
async function askCorrectedTarget(
  deps: CommandDeps,
  prompt: PromptFn,
  current: string,
): Promise<string | null> {
  for (;;) {
    const answer = String(
      await prompt({
        initial: current,
        message: "VPS SSH target (user@host), or empty to go back",
        optional: true,
        type: "text",
      }),
    ).trim();

    if (answer.length === 0) {
      return null;
    }

    // Submitted unchanged — said out loud rather than silently reopening the
    // chooser, which would read as the question having been ignored.
    if (answer === current) {
      writeNotice(
        deps,
        `${answer} is the address that just failed; nothing was changed.`,
      );
      return null;
    }

    const problem = sshTargetProblem(answer);
    if (problem === null) {
      return answer;
    }

    writeNotice(deps, problem);
  }
}

function expandLeadingTilde(path: string): string {
  return path === "~" || path.startsWith("~/")
    ? join(homedir(), path.slice(1))
    : path;
}

/**
 * The colours the copy may use on the values the user copies: on where the
 * box and the guide line are drawn, plain everywhere else — pipes, CI,
 * NO_COLOR, and the injected writers that only claim to be a terminal.
 */
export function paletteFor(deps: CommandDeps): Palette {
  return deps.stderr !== undefined && isInteractiveWritable(deps.stderr)
    ? createPalette(deps.stderr, deps.env)
    : PLAIN_PALETTE;
}

/**
 * One paragraph to the user, on the prompt tree's guide line in a terminal
 * and as plain lines everywhere else. A block of lines is one paragraph: pass
 * the array, not a line at a time.
 */
export function writeNotice(
  deps: CommandDeps,
  message: string | readonly string[],
): void {
  if (deps.stderr !== undefined) {
    writeMessage(deps.stderr, message);
  }
}

/** The typed gate in front of a restore, shared by the ssh and Fly paths. */
export async function confirmTypedRestore(deps: CommandDeps): Promise<void> {
  if (deps.prompt === undefined) {
    throw new UsageError(
      "cmpatch selfhost restore replaces the server's data. Pass --yes to confirm.",
    );
  }

  const answer = await deps.prompt({
    message: 'Type "restore" to continue',
    type: "text",
  });
  const typed = (typeof answer === "string" ? answer : (answer[0] ?? "")).trim();

  // One level stronger than [y/N], as the family's only destructive command.
  if (typed.toLowerCase() !== "restore") {
    throw new DeclinedError("Restore cancelled.");
  }
}

/**
 * Whether an upgrade asks before it changes the server, shared by the ssh and
 * Fly paths. `--yes` answers it; a run that cannot ask and was not given
 * `--yes` is refused here, before anything connects to the server.
 */
export function upgradeAsksFirst(deps: CommandDeps, parsed: ParsedArgs): boolean {
  const yes = readBooleanFlag(parsed, "--yes");
  const interactive = canAsk(deps, parsed);
  if (!interactive && !yes) {
    throw new UsageError(
      "cmpatch selfhost upgrade changes the server. Pass --yes to confirm in a non-interactive run.",
    );
  }
  return interactive && !yes;
}
