// app create | list | show | rename | setting | remove — cli/src/commands/app*.ts
// (@codemagic/patch-cli 0.4.0): the same endpoints and bodies, and the same rule for
// what needs confirmation (only `remove`), and `setting` without a flag showing the
// settings, as in 0.7.0. The one difference is the `framework` that `create` states
// (R34). `--platform` records the app's platform, and nothing else here does (R38).
// See cli-capacitor-tech-spec › Provenance.

import { APP_FRAMEWORK, teamAppsPath } from "../appFramework";
import { isAppPlatform, parseAppPlatform } from "../appPlatform";
import { authenticatedRequest } from "../authenticatedRequest";
import {
  APP_SELECTOR_FLAGS,
  APP_USAGE,
  CONNECTION_FLAGS,
  deletedOutput,
  describeSelector,
  FORMAT_FLAG,
  readApiTarget,
  readAppSelector,
  readBoolean,
  readFormat,
  readString,
  readValidatedInputs,
  requireString,
  TEAM_FLAG,
  YES_FLAG,
  type CommandDefinition,
  type CommandOutput,
} from "../command";
import { UsageError } from "../errors";
import { assertConsentPossible, enforceMutationSafety } from "../mutation";
import { isRecord, writeLine } from "../output";
import {
  getProblemTypeSuffix,
  HttpProblemError,
  ServerFeatureUnavailableError,
} from "../problem-details";
import { resolveAppId, resolveTeamId } from "../resolveNames";

// A server that predates `framework` returns none, and the row is then left out.
// `platform` is always shown: unset and unknown alike read "-".
const APP_FIELDS = [
  ["name", "name"],
  ["id", "id"],
  ["framework", "framework"],
  ["platform", "platform"],
  ["code signing required", "require_code_signing"],
  ["team", "team_id"],
  ["created", "created_at"],
] as const;

function appRecord(result: unknown): CommandOutput {
  return {
    fields: APP_FIELDS,
    json: result,
    kind: "record",
    record: isRecord(result) ? withPlatform(result.app) : result,
  };
}

/** For text: a server that predates `platform` sends none, which reads as unset. */
function withPlatform(app: unknown): unknown {
  return isRecord(app) && !("platform" in app) ? { ...app, platform: null } : app;
}

const PLATFORM_FLAG_VALUE = "ios|android";

const appCreate: CommandDefinition = {
  flags: [
    { help: "Name of the new app, e.g. MyApp-iOS", name: "name", type: "string", value: "name" },
    {
      help: "The platform the app is built for (optional; `app setting --platform` sets it later)",
      name: "platform",
      type: "string",
      value: PLATFORM_FLAG_VALUE,
    },
    {
      help: "Only accept signed releases for this app",
      name: "require-code-signing",
      type: "boolean",
    },
    TEAM_FLAG,
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  notes: [
    "Create one app per platform (MyApp-iOS, MyApp-Android): iOS and Android must not",
    "share a deployment. A new app comes with Staging and Production deployments —",
    "`deployment list` shows their deployment keys.",
  ],
  path: ["app", "create"],
  run: async (values, deps) => {
    const { name, platform, target } = readValidatedInputs({
      name: () => requireString(values, "name"),
      platform: () => readPlatformFlag(values),
      target: () => readApiTarget(values, deps),
    });
    const teamId = await resolveTeamId(deps, target, readString(values, "team"));
    const result = await authenticatedRequest(deps, target, "/v1/apps", {
      body: JSON.stringify({
        framework: APP_FRAMEWORK,
        name,
        ...(platform !== undefined ? { platform } : {}),
        require_code_signing: readBoolean(values, "require-code-signing"),
        team_id: teamId,
      }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": deps.randomUUID(),
      },
      method: "POST",
    });

    // A server that predates the field ignores it and answers without one.
    const app = isRecord(result) ? result.app : undefined;
    if (platform !== undefined && isRecord(app) && !("platform" in app)) {
      writeLine(deps.stderr, `Warning: ${PLATFORM_UNSUPPORTED_MESSAGE} The app was created without one.`);
    }

    return appRecord(result);
  },
  summary: "Create an app (with Staging and Production deployments)",
  usage: `--name <name> [--platform <${PLATFORM_FLAG_VALUE}>] [--require-code-signing] [flags]`,
};

const appList: CommandDefinition = {
  flags: [
    {
      help: "Only apps recorded for this platform",
      name: "platform",
      type: "string",
      value: PLATFORM_FLAG_VALUE,
    },
    TEAM_FLAG,
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  path: ["app", "list"],
  run: async (values, deps) => {
    const platform = readPlatformFlag(values);
    const target = readApiTarget(values, deps);
    const teamId = await resolveTeamId(deps, target, readString(values, "team"));
    // The server does the filtering (see appFramework.ts), so both formats show its
    // response as it came.
    const result = await authenticatedRequest(deps, target, teamAppsPath(teamId, platform), {
      method: "GET",
    });

    const apps = isRecord(result) && Array.isArray(result.apps) ? result.apps.filter(isRecord) : [];
    // A server that predates the field ignores the filter and lists every app.
    if (platform !== undefined && apps.some((app) => !("platform" in app))) {
      writeLine(deps.stderr, `Warning: ${PLATFORM_UNSUPPORTED_MESSAGE} --platform was not applied.`);
    }

    return {
      // No FRAMEWORK column: every row would say the same thing.
      columns: [
        { header: "NAME", path: "name" },
        { header: "ID", path: "id" },
        { header: "PLATFORM", path: "platform" },
        { header: "CODE SIGNING", path: "require_code_signing" },
        { header: "CREATED", path: "created_at" },
      ],
      // Says nothing of other frameworks, as the help does not: whoever uses this CLI sees
      // one kind of app and need not be told that a team can hold another.
      empty:
        platform === undefined
          ? "No apps yet. Create one with `app create --name <name>`."
          : `No apps recorded for ${platform}. \`app list\` without --platform shows every app.`,
      json: result,
      kind: "list",
      rows: apps,
    };
  },
  summary: "List the team's apps",
  usage: `[--platform <${PLATFORM_FLAG_VALUE}>] [flags]`,
};

const appShow: CommandDefinition = {
  flags: [...APP_SELECTOR_FLAGS, ...CONNECTION_FLAGS, FORMAT_FLAG],
  path: ["app", "show"],
  run: async (values, deps) => {
    const { selector, target } = readValidatedInputs({
      selector: () => readAppSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const appId = await resolveAppId(deps, target, selector);

    return appRecord(
      await authenticatedRequest(deps, target, `/v1/apps/${encodeURIComponent(appId)}`, {
        method: "GET",
      }),
    );
  },
  summary: "Show one app",
  usage: `${APP_USAGE} [flags]`,
};

async function patchApp(
  values: Parameters<CommandDefinition["run"]>[0],
  deps: Parameters<CommandDefinition["run"]>[1],
  body: Record<string, unknown>,
): Promise<CommandOutput> {
  const { selector, target } = readValidatedInputs({
    selector: () => readAppSelector(values),
    target: () => readApiTarget(values, deps),
  });
  const appId = await resolveAppId(deps, target, selector);

  let result: unknown;
  try {
    result = await authenticatedRequest(deps, target, `/v1/apps/${encodeURIComponent(appId)}`, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    });
  } catch (error) {
    throw Object.keys(body).join() === "platform" && isRefusedByServerWithoutPlatform(error)
      ? new ServerFeatureUnavailableError(
          new HttpProblemError(
            { ...error.problem, hint: PLATFORM_UNSUPPORTED_MESSAGE },
            error.responseStatus,
            error.serverUrl,
          ),
          PLATFORM_UNSUPPORTED_MESSAGE,
        )
      : error;
  }

  // Sent with another setting, an older server applies that one and ignores the platform.
  const app = isRecord(result) ? result.app : undefined;
  if ("platform" in body && isRecord(app) && !("platform" in app)) {
    writeLine(deps.stderr, `Warning: ${PLATFORM_UNSUPPORTED_MESSAGE}`);
  }

  return appRecord(result);
}

const PLATFORM_UNSUPPORTED_MESSAGE =
  "This server does not record an app's platform (server too old). Upgrade the server to set it.";

/**
 * An older server reads a body that holds only `platform` as empty and refuses it as a
 * validation error naming no field; one that records platforms names `platform`.
 */
function isRefusedByServerWithoutPlatform(error: unknown): error is HttpProblemError {
  if (
    !(error instanceof HttpProblemError) ||
    error.responseStatus !== 400 ||
    getProblemTypeSuffix(error.problem.type) !== "validation-error"
  ) {
    return false;
  }
  const fieldErrors = Array.isArray(error.problem.errors) ? error.problem.errors : [];
  return !fieldErrors.some((fieldError) => isRecord(fieldError) && fieldError.field === "platform");
}

const appRename: CommandDefinition = {
  flags: [
    { help: "The app's new name", name: "new-name", type: "string", value: "name" },
    ...APP_SELECTOR_FLAGS,
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  mutatesWithoutConfirm: true,
  path: ["app", "rename"],
  run: async (values, deps) => {
    const { name } = readValidatedInputs({
      name: () => requireString(values, "new-name"),
      selector: () => readAppSelector(values),
      target: () => readApiTarget(values, deps),
    });
    return patchApp(values, deps, { name });
  },
  summary: "Rename an app",
  usage: `${APP_USAGE} --new-name <name> [flags]`,
};

const appSetting: CommandDefinition = {
  flags: [
    {
      help: "Whether the app only accepts signed releases (omit it to see the current settings)",
      name: "require-code-signing",
      type: "string",
      value: "true|false",
    },
    {
      allowEmpty: true,
      help: 'The platform the app is built for; "" clears it (omit it to see the current settings)',
      name: "platform",
      type: "string",
      value: PLATFORM_FLAG_VALUE,
    },
    ...APP_SELECTOR_FLAGS,
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  mutatesWithoutConfirm: true,
  notes: [
    "With code signing required, `release create` needs --private-key-path, and the SDK",
    "needs the matching `publicKey` to verify what it installs.",
    "",
    "A recorded platform is checked by `binary register`, which refuses an artifact of the",
    "other platform, and by `release promote`, which refuses an app of the other platform.",
  ],
  path: ["app", "setting"],
  run: async (values, deps) => {
    const requireCodeSigning = readString(values, "require-code-signing");
    // Read raw: "" is a value here, the one that clears the platform.
    const platform = typeof values.platform === "string" ? values.platform : undefined;
    // Without a setting to change this reads the app: both routes answer `{ app }`.
    if (requireCodeSigning === undefined && platform === undefined) return appShow.run(values, deps);
    if (
      requireCodeSigning !== undefined &&
      requireCodeSigning !== "true" &&
      requireCodeSigning !== "false"
    ) {
      throw new UsageError(
        `--require-code-signing must be "true" or "false" (got "${requireCodeSigning}").`,
      );
    }
    if (platform !== undefined && platform !== "" && !isAppPlatform(platform)) {
      throw new UsageError(`--platform must be "ios" or "android", or "" to clear it (got "${platform}").`);
    }

    return patchApp(values, deps, {
      ...(platform !== undefined ? { platform: platform === "" ? null : platform } : {}),
      ...(requireCodeSigning !== undefined
        ? { require_code_signing: requireCodeSigning === "true" }
        : {}),
    });
  },
  summary: "Show or change an app's settings",
  usage: `${APP_USAGE} [--require-code-signing=<true|false>] [--platform <${PLATFORM_FLAG_VALUE}>] [flags]`,
};

const appRemove: CommandDefinition = {
  flags: [...APP_SELECTOR_FLAGS, YES_FLAG, ...CONNECTION_FLAGS, FORMAT_FLAG],
  notes: ["Deletes the app with its deployments and releases. This cannot be undone."],
  path: ["app", "remove"],
  run: async (values, deps) => {
    const { selector, target } = readValidatedInputs({
      selector: () => readAppSelector(values),
      target: () => readApiTarget(values, deps),
    });
    const consent = {
      commandName: "app remove",
      format: readFormat(values),
      nonInteractive: readBoolean(values, "non-interactive"),
      yes: readBoolean(values, "yes"),
    };
    // A missing --yes fails before any request; the question is asked after the name
    // is resolved, so that it names the app that will be deleted — names match
    // case-insensitively, and "Payments" may turn out to be `payments`.
    assertConsentPossible(deps, consent);
    const appId = await resolveAppId(deps, target, selector);
    await enforceMutationSafety(deps, {
      ...consent,
      fields: [
        ["serverUrl", target.serverUrl],
        ["app", describeSelector(selector)],
        ["appId", appId],
      ],
    });
    await authenticatedRequest(deps, target, `/v1/apps/${encodeURIComponent(appId)}`, {
      method: "DELETE",
    });

    return deletedOutput("app", appId, `Removed app ${appId}.`);
  },
  summary: "Delete an app, its deployments and its releases",
  usage: `${APP_USAGE} [--yes] [flags]`,
};

function readPlatformFlag(values: Parameters<CommandDefinition["run"]>[0]): string | undefined {
  const platform = readString(values, "platform");
  return platform === undefined ? undefined : parseAppPlatform(platform);
}

export const appCommands: readonly CommandDefinition[] = [
  appCreate,
  appList,
  appShow,
  appRename,
  appSetting,
  appRemove,
];
