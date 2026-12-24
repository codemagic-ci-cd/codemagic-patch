import type { ApiTarget } from "./authenticatedRequest";
import { CLI_NAME } from "./branding";
import {
  readApiTarget,
  readAppSelector,
  readDeploymentSelector,
  readReleaseSelector,
  readString,
  type CommandDefinition,
  type FlagValues,
} from "./command";
import type { CliDeps } from "./deps";
import { MissingFlagError, UsageError, type PromptableFlag } from "./errors";
import {
  CUSTOM_CHOICE_SENTINEL,
  listApps,
  listBinaryVersionChoices,
  listDeployments,
  listFailureCodeChoices,
  listFailureReasonChoices,
  listReleaseChoices,
  listTeams,
  listTokenChoices,
  NO_CODE_CHOICE_SENTINEL,
  promptLoginServerUrl,
  promptNamedResource,
  promptRolloutPercentage,
  promptSelect,
  promptServerUrl,
  promptTargetBinaryVersion,
  promptValue,
} from "./flagPrompts";
import { commandName } from "./registry";
import {
  resolveAppId,
  resolveDeploymentId,
  resolveReleaseId,
  resolveTeamId,
} from "./resolveNames";

export type ResolvedAnswers = Partial<Record<PromptableFlag, boolean | string>>;

/**
 * Resolves a single `MissingFlagError` interactively, returning the newly
 * collected flag values (including any parent selector like `--server-url` or
 * `--team` that had to be picked to list candidates).
 */
export async function resolveMissingFlag(input: {
  definition: CommandDefinition;
  deps: CliDeps;
  error: MissingFlagError;
  values: FlagValues;
}): Promise<ResolvedAnswers> {
  const { definition, deps, error, values } = input;
  const prompt = deps.prompt;
  if (prompt === undefined) {
    return {};
  }

  const cmd = commandName(definition);
  const inferSoleEntry = definition.mutatesWithoutConfirm !== true;
  const answers: ResolvedAnswers = {};
  const workingValues: FlagValues = { ...values };

  const record = (flag: PromptableFlag, value: boolean | string): void => {
    answers[flag] = value;
    workingValues[flag] = value;
  };

  const ensureApiTarget = async (): Promise<ApiTarget> => {
    try {
      return readApiTarget(workingValues, deps);
    } catch (err) {
      if (err instanceof MissingFlagError && err.flag === "server-url") {
        const url = await promptServerUrl(deps, prompt);
        if (url.length === 0) {
          throw err;
        }
        record("server-url", url);
        return readApiTarget(workingValues, deps);
      }
      throw err;
    }
  };

  const withTeamResolution = async <T>(
    target: ApiTarget,
    resolve: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await resolve();
    } catch (err) {
      if (err instanceof MissingFlagError && err.flag === "team") {
        const teams = err.teams ?? (await listTeams(deps, target));
        const chosen = await promptNamedResource(prompt, "Select team", teams, "team", true);
        record("team", chosen.name);
        return resolve();
      }
      throw err;
    }
  };

  const ensureTeamId = async (target: ApiTarget): Promise<string> => {
    const explicitTeam = readString(workingValues, "team");
    if (explicitTeam !== undefined) {
      return resolveTeamId(deps, target, explicitTeam);
    }

    const teams = await listTeams(deps, target);
    const chosen = await promptNamedResource(prompt, "Select team", teams, "team", true);
    if (teams.length > 1) {
      record("team", chosen.name);
    }
    return chosen.id;
  };

  const ensureAppId = async (target: ApiTarget): Promise<string> => {
    const appId = readString(workingValues, "app-id");
    if (appId !== undefined) {
      return appId;
    }
    const appName = readString(workingValues, "app");
    if (appName !== undefined) {
      return withTeamResolution(target, () =>
        resolveAppId(deps, target, readAppSelector(workingValues)),
      );
    }

    const teamId = await ensureTeamId(target);
    const apps = await listApps(deps, target, teamId);
    const chosen = await promptNamedResource(
      prompt,
      "Select app",
      apps,
      "app",
      inferSoleEntry,
    );
    record("app", chosen.name);
    return chosen.id;
  };

  const resolveScopeDeploymentId = async (
    target: ApiTarget,
    deploymentFlags?: { deployment: string; deploymentId: string },
  ): Promise<string> =>
    withTeamResolution(target, () =>
      resolveDeploymentId(deps, target, readDeploymentSelector(workingValues, deploymentFlags)),
    );

  const resolveScopeReleaseId = async (target: ApiTarget): Promise<string> =>
    withTeamResolution(target, () =>
      resolveReleaseId(deps, target, readReleaseSelector(workingValues)),
    );

  switch (error.flag) {
    case "server-url": {
      // login is the one command that can name the hosted server. Every other
      // missing URL stays a typed address.
      const url =
        cmd === "login"
          ? await promptLoginServerUrl(deps, prompt)
          : await promptServerUrl(deps, prompt);
      if (url.length > 0) {
        record("server-url", url);
      }
      return answers;
    }

    case "team": {
      const target = await ensureApiTarget();
      const teams = error.teams ?? (await listTeams(deps, target));
      const chosen = await promptNamedResource(prompt, "Select team", teams, "team", true);
      record("team", chosen.name);
      return answers;
    }

    case "app": {
      const target = await ensureApiTarget();
      await ensureAppId(target);
      return answers;
    }

    case "deployment":
    case "source-deployment":
    case "dest-deployment": {
      const target = await ensureApiTarget();
      const appId = await ensureAppId(target);
      const deployments = await listDeployments(deps, target, appId);
      const message =
        error.flag === "source-deployment"
          ? "Select source deployment"
          : error.flag === "dest-deployment"
            ? "Select destination deployment"
            : "Select deployment";
      const chosen = await promptNamedResource(
        prompt,
        message,
        deployments,
        "deployment",
        inferSoleEntry,
      );
      record(error.flag, chosen.name);
      return answers;
    }

    case "label": {
      const target = await ensureApiTarget();
      const isPromote = cmd === "release promote";
      const deploymentId = await resolveScopeDeploymentId(
        target,
        isPromote
          ? { deployment: "source-deployment", deploymentId: "source-deployment-id" }
          : undefined,
      );
      const releases = await listReleaseChoices(deps, target, deploymentId);
      if (releases.length === 0) {
        throw new UsageError("No releases found in this deployment. Publish one first.");
      }
      const picked = await promptSelect(
        prompt,
        isPromote ? "Select release to promote" : "Select release",
        releases,
      );
      record("label", picked);
      return answers;
    }

    case "name": {
      const noun = definition.path[0] ?? "item";
      const value = await promptValue(prompt, `Name for the new ${noun}`);
      if (value.length > 0) {
        record("name", value);
      }
      return answers;
    }

    case "new-name": {
      const value = await promptValue(prompt, "New name");
      if (value.length > 0) {
        record("new-name", value);
      }
      return answers;
    }

    case "bundle-path": {
      const value = await promptValue(prompt, "Path to the bundle");
      if (value.length > 0) {
        record("bundle-path", value);
      }
      return answers;
    }

    case "artifact": {
      const value = await promptValue(prompt, "Path to the store artifact (.ipa, .apk, .aab)");
      if (value.length > 0) {
        record("artifact", value);
      }
      return answers;
    }

    case "target-binary-version": {
      if (cmd === "binary remove") {
        const target = await ensureApiTarget();
        const deploymentId = await resolveScopeDeploymentId(target);
        const choices = await listBinaryVersionChoices(deps, target, deploymentId);
        if (choices.length === 0) {
          throw new UsageError("No binary versions found in this deployment.");
        }
        const [only] = choices;
        const picked =
          inferSoleEntry && choices.length === 1 && only !== undefined
            ? only.value
            : await promptSelect(prompt, "Select target binary version", choices);
        record("target-binary-version", picked);
        return answers;
      }

      const version = await promptTargetBinaryVersion(deps, prompt);
      if (version.length > 0) {
        record("target-binary-version", version);
      }
      return answers;
    }

    case "token-id": {
      const target = await ensureApiTarget();
      const choices = await listTokenChoices(deps, target);
      if (choices.length === 0) {
        throw new UsageError("No API tokens found.");
      }
      // Always prompt even for a single token: confirm shows the opaque token ID.
      const picked = await promptSelect(prompt, "Select token to revoke", choices);
      record("token-id", picked);
      return answers;
    }

    case "reason": {
      const target = await ensureApiTarget();
      const scope = await resolveFailureScope(
        cmd,
        target,
        resolveScopeDeploymentId,
        resolveScopeReleaseId,
      );
      const choices =
        scope !== undefined ? await listFailureReasonChoices(deps, target, scope) : [];
      if (choices.length === 0) {
        const value = await promptValue(prompt, "Failure reason");
        if (value.length > 0) {
          record("reason", value);
        }
      } else {
        const picked = await promptSelect(prompt, "Select failure reason", [
          ...choices,
          { title: "Enter another reason…", value: CUSTOM_CHOICE_SENTINEL },
        ]);
        const value =
          picked === CUSTOM_CHOICE_SENTINEL
            ? await promptValue(prompt, "Failure reason")
            : picked;
        if (value.length > 0) {
          record("reason", value);
        }
      }
      return answers;
    }

    case "code": {
      const target = await ensureApiTarget();
      const reason = readString(workingValues, "reason");
      const scope =
        reason !== undefined
          ? await resolveFailureScope(
              cmd,
              target,
              resolveScopeDeploymentId,
              resolveScopeReleaseId,
            )
          : undefined;
      const choices =
        scope !== undefined && reason !== undefined
          ? await listFailureCodeChoices(deps, target, scope, reason)
          : [];
      const options =
        choices.length > 0
          ? [
              ...choices,
              { title: "Enter another code…", value: CUSTOM_CHOICE_SENTINEL },
            ]
          : [
              { title: "(no code)", value: NO_CODE_CHOICE_SENTINEL },
              { title: "Enter a failure code…", value: CUSTOM_CHOICE_SENTINEL },
            ];
      const picked = await promptSelect(prompt, "Select failure code", options);
      if (picked === NO_CODE_CHOICE_SENTINEL) {
        record("no-code", true);
      } else if (picked === CUSTOM_CHOICE_SENTINEL) {
        const value = await promptValue(prompt, "Failure code");
        if (value.length > 0) {
          record("code", value);
        }
      } else {
        record("code", picked);
      }
      return answers;
    }

    case "rollout-percentage": {
      const rollout = await promptRolloutPercentage(deps, prompt, String(error.rolloutDefault ?? 100));
      record("rollout-percentage", String(rollout));
      return answers;
    }

    case "no-code":
      return answers;
  }
}

async function resolveFailureScope(
  cmd: string,
  target: ApiTarget,
  resolveScopeDeploymentId: (target: ApiTarget) => Promise<string>,
  resolveScopeReleaseId: (target: ApiTarget) => Promise<string>,
): Promise<{ id: string; kind: "deployment" | "release" } | undefined> {
  if (cmd === "deployment failures" || cmd === "deployment failure-events") {
    return { id: await resolveScopeDeploymentId(target), kind: "deployment" };
  }

  if (cmd === "release failures" || cmd === "release failure-events") {
    return { id: await resolveScopeReleaseId(target), kind: "release" };
  }

  return undefined;
}

const SAFE_SHELL_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/u;

function quoteForShell(token: string): string {
  if (token.length > 0 && SAFE_SHELL_TOKEN.test(token)) {
    return token;
  }
  return `'${token.replace(/'/gu, `'\\''`)}'`;
}

function redactSecretFlags(argv: readonly string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--token") {
      result.push(token);
      if (i + 1 < argv.length) {
        result.push("<redacted>");
        i += 1;
      }
      continue;
    }
    if (token.startsWith("--token=")) {
      result.push("--token=<redacted>");
      continue;
    }
    result.push(token);
  }
  return result;
}

export function formatUsingLine(
  replayArgv: readonly string[],
  answers: ResolvedAnswers,
): string | null {
  const extra: string[] = [];
  for (const [flag, value] of Object.entries(answers)) {
    if (value === true) {
      extra.push(`--${flag}`);
    } else if (typeof value === "string" && value.length > 0) {
      extra.push(`--${flag}`, value);
    }
  }
  if (extra.length === 0) {
    return null;
  }

  const tokens = redactSecretFlags([...replayArgv, ...extra]).map(quoteForShell);
  return `Using: ${CLI_NAME} ${tokens.join(" ")}`;
}

/** Drops `--token <val>` / `--token=<val>` from argv after a 401 sign-in retry. */
export function stripTokenOption(argv: readonly string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--token") {
      i += 1;
      continue;
    }
    if (token.startsWith("--token=")) {
      continue;
    }
    result.push(token);
  }
  return result;
}
