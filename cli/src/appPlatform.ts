// The platform an app records, and how a release command settles on one.
//
// An app is for one platform. A command that publishes to an app's deployment
// takes its platform from `--platform`, else from the app, else from project
// config, else asks. A flag or config value that names the other platform is
// refused before anything is built: the server would refuse the upload with
// `409 platform-mismatch` anyway, after the bundle and fingerprint were paid for.
//
// A server that predates the field sends no `platform` key. Its apps record
// nothing, and the hint to record one is left out: there is nowhere to put it.

import type {
  AppPlatform,
  DeploymentSelector,
  PlatformSource,
} from "./commandTypes";
import { promptPlatform } from "./flagPrompts";
import { writeLine } from "./output";
import { detectNativePlatforms } from "./projectAnalysis";
import {
  resolveTargetApp,
  type ResolveOptions,
  type TargetApp,
} from "./commands/resolveNames";
import {
  canPromptOnStderr,
  type CommandDeps,
  UsageError,
  ValidationError,
} from "./commands/shared";

const PROJECT_CONFIG_FILE = "codemagic-patch.config.json";

export type ReleasePlatform = {
  app: TargetApp | null;
  /**
   * The selector with the app replaced by its id, so the deployment lookup
   * that follows does not list the team's apps a second time.
   */
  deployment: DeploymentSelector;
  platform: AppPlatform | undefined;
};

export type ReleasePlatformInput = {
  /**
   * When true, do not reject a platform that disagrees with the app's recorded
   * platform locally; return the requested platform so read-only diagnostics
   * (`release check`) can let the server report the mismatch in its verdict.
   */
  allowMismatch?: boolean;
  deployment: DeploymentSelector;
  /** Under JSON output the hint line is left out. */
  machineOutput: boolean;
  /** No platform question: the run cannot ask. */
  nonInteractive: boolean;
  /** How the app's team is resolved when it is named by name only. */
  resolveOptions: ResolveOptions;
  /** The platform the command has without the app: flag, config or artifact. */
  platform?: AppPlatform;
  platformSource?: PlatformSource | "artifact";
  projectRoot: string;
  /** Whether the command cannot run without a platform. */
  required: boolean;
  serverUrl: string;
  token?: string;
};

export async function resolveReleasePlatform(
  input: ReleasePlatformInput,
  deps: CommandDeps,
): Promise<ReleasePlatform> {
  const app = await resolveTargetApp(
    input.deployment,
    input.serverUrl,
    input.token,
    deps,
    input.resolveOptions,
  );
  const deployment: DeploymentSelector =
    app !== null && input.deployment.deploymentName !== undefined
      ? { appId: app.id, deploymentName: input.deployment.deploymentName }
      : input.deployment;

  if (app?.platform !== undefined && app.platform !== null) {
    if (input.platform !== undefined && input.platform !== app.platform) {
      if (input.allowMismatch === true) {
        return { app, deployment, platform: input.platform };
      }
      throw platformMismatchError(app, input.platform, input.platformSource);
    }
    return { app, deployment, platform: app.platform };
  }

  let platform = input.platform;
  if (platform === undefined && input.required) {
    platform = await askPlatform(input, app, deps);
  }
  if (app?.platform === null && !input.machineOutput && deps.stderr !== undefined) {
    writeLine(deps.stderr, missingAppPlatformHint(app, platform));
  }
  return { app, deployment, platform };
}

/** One line, for a person: the app has no platform, and how to record it. */
export function missingAppPlatformHint(
  app: Pick<TargetApp, "id" | "name">,
  platform: AppPlatform | undefined,
): string {
  return `App ${app.name} has no platform recorded. Record it with \`${appPlatformCommand(app, platform)}\`.`;
}

export function appPlatformCommand(
  app: Pick<TargetApp, "id">,
  platform: AppPlatform | undefined,
): string {
  return `cmpatch app setting --app-id ${app.id} --platform ${platform ?? "<ios|android>"}`;
}

function platformMismatchError(
  app: TargetApp,
  platform: AppPlatform,
  source: ReleasePlatformInput["platformSource"],
): ValidationError {
  const appLabel = `app ${app.name} (${app.id}) records platform ${app.platform}`;
  switch (source) {
    case "artifact":
      return new ValidationError(
        `The artifact is a build for ${platform}, but ${appLabel}. Pass a deployment of the ${platform} app.`,
      );
    case "config":
      return new ValidationError(
        `${PROJECT_CONFIG_FILE} sets platform ${platform}, but ${appLabel}. The config and the app disagree: fix "platform" or the app in ${PROJECT_CONFIG_FILE}, or pass --platform ${app.platform} for this app.`,
      );
    default:
      return new ValidationError(
        `--platform ${platform} does not match: ${appLabel}. Leave out --platform to use the app's, or pass a deployment of the ${platform} app.`,
      );
  }
}

async function askPlatform(
  input: ReleasePlatformInput,
  app: TargetApp | null,
  deps: CommandDeps,
): Promise<AppPlatform> {
  if (deps.prompt !== undefined && canPromptOnStderr(deps, input.nonInteractive)) {
    return promptPlatform(
      deps.prompt,
      await detectNativePlatforms(deps, input.projectRoot),
    );
  }

  throw new UsageError(
    app === null
      ? "Missing required flag --platform"
      : app.platform === null
        ? `Missing required flag --platform: app ${app.name} has no platform recorded. Pass --platform ios|android, or record it with \`${appPlatformCommand(app, undefined)}\`.`
        : `Missing required flag --platform: this server records no platform for app ${app.name}. Pass --platform ios|android.`,
  );
}
