import type { DeploymentSettingCommand } from "../commandTypes";
import { teamAppsPath } from "../appFramework";
import { authenticatedRequest } from "../authenticatedRequest";
import { isRecord } from "../output";
import { resolveAppId, resolveDeploymentId } from "./resolveNames";
import { buildApiUrl, UsageError, type CommandDeps } from "./shared";

/**
 * Without a setting flag this is a read of the deployment; with one it is the
 * update. Both answer `{ deployment }`, so one view renders either result.
 * There is no single-deployment GET: the read uses the app's deployment list,
 * or walks visible teams/apps when only `--deployment-id` is given.
 */
export async function executeDeploymentSetting(
  command: DeploymentSettingCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const deploymentId = await resolveDeploymentId(
    command.deployment,
    command.serverUrl,
    command.token,
    deps,
  );

  const autoDisablePatch = buildAutoDisablePatch(command);
  if (autoDisablePatch !== undefined) {
    return authenticatedRequest(deps, {
      init: {
        body: JSON.stringify({
          auto_disable: autoDisablePatch,
        }),
        headers: {
          "content-type": "application/json",
        },
        method: "PATCH",
      },
      serverUrl: command.serverUrl,
      token: command.token,
      url: buildApiUrl(
        command.serverUrl,
        `/v1/deployments/${encodeURIComponent(deploymentId)}`,
      ),
    });
  }

  const deployment = await readDeployment(command, deploymentId, deps);
  return { deployment };
}

function buildAutoDisablePatch(
  command: DeploymentSettingCommand,
): Record<string, unknown> | undefined {
  const patch = Object.fromEntries(
    Object.entries({
      disable_threshold: command.autoDisableDisableThreshold,
      enabled: command.autoDisable,
      min_age_minutes: command.autoDisableMinAgeMinutes,
      min_reports: command.autoDisableMinReports,
      warning_threshold: command.autoDisableWarningThreshold,
    }).filter(([, value]) => value !== undefined),
  );
  return Object.keys(patch).length > 0 ? patch : undefined;
}

async function readDeployment(
  command: DeploymentSettingCommand,
  deploymentId: string,
  deps: CommandDeps,
): Promise<unknown> {
  const appId = await resolveAppIdForDeploymentRead(command, deps);
  if (appId !== undefined) {
    const deployment = await findDeploymentOnApp(
      appId,
      deploymentId,
      command,
      deps,
    );
    if (deployment === undefined) {
      throw new UsageError(
        `Deployment ${deploymentId} was not found on app ${appId}.`,
      );
    }
    return deployment;
  }

  const deployment = await findDeploymentAcrossVisibleApps(
    deploymentId,
    command,
    deps,
  );
  if (deployment === undefined) {
    throw new UsageError(
      [
        `Deployment ${deploymentId} was not found.`,
        `Context: server ${command.serverUrl}.`,
        "Next: check the deployment ID, or pass --app and --deployment.",
      ].join("\n"),
    );
  }
  return deployment;
}

/**
 * When the selector carries an app (name or id), list that app. When it is
 * only `--deployment-id`, return undefined so the caller searches visible apps
 * (`--app` cannot be combined with `--deployment-id` in the shared selector).
 */
async function resolveAppIdForDeploymentRead(
  command: DeploymentSettingCommand,
  deps: CommandDeps,
): Promise<string | undefined> {
  const selector = command.deployment;
  if ("appId" in selector && typeof selector.appId === "string") {
    return selector.appId;
  }
  if ("appName" in selector && typeof selector.appName === "string") {
    return resolveAppId(
      "teamId" in selector && typeof selector.teamId === "string"
        ? { appName: selector.appName, teamId: selector.teamId }
        : "teamName" in selector && typeof selector.teamName === "string"
          ? { appName: selector.appName, teamName: selector.teamName }
          : { appName: selector.appName },
      command.serverUrl,
      command.token,
      deps,
    );
  }
  return undefined;
}

async function findDeploymentOnApp(
  appId: string,
  deploymentId: string,
  command: DeploymentSettingCommand,
  deps: CommandDeps,
): Promise<unknown | undefined> {
  const listed = (await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/apps/${encodeURIComponent(appId)}/deployments`,
    ),
  })) as { deployments?: unknown[] };

  if (!Array.isArray(listed.deployments)) {
    throw new UsageError(
      'Malformed deployments response: expected { "deployments": [...] }',
    );
  }

  return listed.deployments.find(
    (row) => isRecord(row) && row.id === deploymentId,
  );
}

/**
 * `--deployment-id` alone is not framework-filtered: walk every visible team
 * and app until the id matches.
 */
async function findDeploymentAcrossVisibleApps(
  deploymentId: string,
  command: DeploymentSettingCommand,
  deps: CommandDeps,
): Promise<unknown | undefined> {
  const teamsResponse = (await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(command.serverUrl, "/v1/teams"),
  })) as { teams?: Array<{ id?: string }> };

  if (!Array.isArray(teamsResponse.teams)) {
    throw new UsageError(
      'Malformed teams response: expected { "teams": [{ "id": string }] }',
    );
  }

  for (const team of teamsResponse.teams) {
    if (typeof team.id !== "string" || team.id.length === 0) {
      continue;
    }
    const appsResponse = (await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl: command.serverUrl,
      token: command.token,
      url: buildApiUrl(
        command.serverUrl,
        teamAppsPath(team.id, { allFrameworks: true }),
      ),
    })) as { apps?: Array<{ id?: string }> };

    if (!Array.isArray(appsResponse.apps)) {
      throw new UsageError(
        'Malformed apps response: expected { "apps": [{ "id": string }] }',
      );
    }

    for (const app of appsResponse.apps) {
      if (typeof app.id !== "string" || app.id.length === 0) {
        continue;
      }
      const deployment = await findDeploymentOnApp(
        app.id,
        deploymentId,
        command,
        deps,
      );
      if (deployment !== undefined) {
        return deployment;
      }
    }
  }

  return undefined;
}
