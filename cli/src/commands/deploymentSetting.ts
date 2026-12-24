import type { DeploymentSettingCommand } from "../commandTypes";
import { teamAppsPath } from "../appFramework";
import { authenticatedRequest } from "../authenticatedRequest";
import { HttpStatusError } from "../http";
import { isRecord } from "../output";
import {
  getProblemTypeSuffix,
  HttpProblemError,
  ServerFeatureUnavailableError,
} from "../problem-details";
import {
  deploymentHasProtectedField,
  PROTECTED_UNSUPPORTED_FALSE_WARNING,
  PROTECTED_UNSUPPORTED_IGNORED_MESSAGE,
  PROTECTED_UNSUPPORTED_NO_CHANGE_MESSAGE,
  protectedUnsupportedError,
} from "./deploymentProtection";
import { resolveAppId, resolveDeploymentId } from "./resolveNames";
import { buildApiUrl, UsageError, type CommandDeps } from "./shared";

const RELEASE_GATES_UNSUPPORTED_NO_CHANGE_MESSAGE =
  "This server does not support deployment release gates (server too old). Upgrade the server and re-run; nothing was changed.";

const RELEASE_GATES_UNSUPPORTED_IGNORED_MESSAGE =
  "This server does not support deployment release gates (server too old), so the requested release-gate flags were not applied. Upgrade the server and re-run.";

const RELEASE_GATES_UNSUPPORTED_FALSE_WARNING =
  "This server does not support deployment release gates (server too old); the =false gate flags had no effect.";

/**
 * Without setting flags this is a read of the deployment (`GET /v1/deployments/:id`,
 * falling back to the v0.12.0 list/walk read when talking to an older server that
 * lacks the single-deployment route); with one or more setting flags it is the
 * update (`PATCH /v1/deployments/:id`). Both paths answer `{ deployment }`, so one
 * view renders either result.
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
  const url = buildApiUrl(
    command.serverUrl,
    `/v1/deployments/${encodeURIComponent(deploymentId)}`,
  );

  const autoDisablePatch = buildAutoDisablePatch(command);
  const body: {
    phased_rollout?: Record<string, unknown>;
    auto_disable?: Record<string, unknown>;
    protected?: boolean;
    require_promotion?: boolean;
    require_service_account?: boolean;
  } = {};

  if (command.phasedRollout) {
    const current = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl: command.serverUrl,
      token: command.token,
      url,
    }).catch((error: unknown) => {
      if (error instanceof HttpStatusError && error.isMissingRoute()) return null;
      throw error;
    });
    if (!isRecord(current) || !isRecord(current.deployment) || !isRecord(current.deployment.phased_rollout)) {
      throw settingUnsupportedError(
        command.serverUrl,
        "Upgrade the server to configure phased rollout. Nothing was changed.",
        "phased_rollout_unsupported",
      );
    }
    body.phased_rollout = command.phasedRollout;
  }
  if (autoDisablePatch !== undefined) {
    body.auto_disable = autoDisablePatch;
  }
  if (command.requirePromotion !== undefined) {
    body.require_promotion = command.requirePromotion;
  }
  if (command.requireServiceAccount !== undefined) {
    body.require_service_account = command.requireServiceAccount;
  }
  if (command.protected !== undefined) {
    body.protected = command.protected;
  }

  if (Object.keys(body).length === 0) {
    try {
      return await authenticatedRequest(deps, {
        init: { method: "GET" },
        serverUrl: command.serverUrl,
        token: command.token,
        url,
      });
    } catch (error) {
      // Remove once the minimum supported server version includes GET /v1/deployments/:id.
      if (error instanceof HttpStatusError && error.isMissingRoute()) {
        const deployment = await readDeploymentLegacy(command, deploymentId, deps);
        return { deployment };
      }
      throw error;
    }
  }

  const hasGateFlags =
    command.requirePromotion !== undefined ||
    command.requireServiceAccount !== undefined;
  const enablesGate =
    command.requirePromotion === true || command.requireServiceAccount === true;
  const hasAutoDisable = autoDisablePatch !== undefined;
  const hasProtected = command.protected !== undefined;
  const protectedOnly = hasProtected && Object.keys(body).length === 1;

  // An older server would apply the other fields and drop `protected`; a
  // `protected`-only body is refused there with a 400 instead (below).
  if (hasProtected && !protectedOnly) {
    await assertServerSupportsProtectedForUpdate(
      command.serverUrl,
      command.token,
      url,
      deps,
    );
  }

  // When combining auto_disable with enabling a release gate, verify gate
  // support before PATCH so an older server cannot partially apply auto_disable
  // while silently dropping the guardrail.
  if (enablesGate && hasAutoDisable) {
    await assertServerSupportsReleaseGatesForUpdate(
      command.serverUrl,
      command.token,
      url,
      deps,
    );
  }

  let response: unknown;
  try {
    response = await authenticatedRequest(deps, {
      init: {
        body: JSON.stringify(body),
        headers: {
          "content-type": "application/json",
        },
        method: "PATCH",
      },
      serverUrl: command.serverUrl,
      token: command.token,
      url,
    });
  } catch (error) {
    if (
      !hasAutoDisable &&
      (hasGateFlags || protectedOnly) &&
      isGateOnlyUpdateRefusedByOlderServer(error)
    ) {
      const message = protectedOnly
        ? PROTECTED_UNSUPPORTED_NO_CHANGE_MESSAGE
        : RELEASE_GATES_UNSUPPORTED_NO_CHANGE_MESSAGE;
      throw new ServerFeatureUnavailableError(
        new HttpProblemError(
          { ...error.problem, hint: message },
          error.responseStatus,
          error.serverUrl,
        ),
        message,
      );
    }
    throw error;
  }

  if (hasGateFlags && isMissingRequestedGateFields(response, command)) {
    if (enablesGate) {
      throw settingUnsupportedError(
        command.serverUrl,
        RELEASE_GATES_UNSUPPORTED_IGNORED_MESSAGE,
      );
    }
    response = appendWarning(response, {
      code: "release-gates-unsupported",
      detail: RELEASE_GATES_UNSUPPORTED_FALSE_WARNING,
    });
  }

  const updated = isRecord(response) ? response.deployment : undefined;
  if (command.phasedRollout && (!isRecord(updated) || !isRecord(updated.phased_rollout))) {
    throw settingUnsupportedError(
      command.serverUrl,
      "The server did not confirm the phased rollout settings. Check the deployment before retrying.",
      "phased_rollout_unsupported",
    );
  }
  if (hasProtected && isRecord(updated) && !deploymentHasProtectedField(updated)) {
    if (command.protected) {
      throw protectedUnsupportedError(
        command.serverUrl,
        PROTECTED_UNSUPPORTED_IGNORED_MESSAGE,
      );
    }
    response = appendWarning(response, PROTECTED_UNSUPPORTED_FALSE_WARNING);
  }

  return response;
}

async function assertServerSupportsProtectedForUpdate(
  serverUrl: string,
  token: string | undefined,
  deploymentUrl: string,
  deps: CommandDeps,
): Promise<void> {
  let response: unknown;
  try {
    response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url: deploymentUrl,
    });
  } catch (error) {
    if (error instanceof HttpStatusError && error.isMissingRoute()) {
      throw protectedUnsupportedError(
        serverUrl,
        PROTECTED_UNSUPPORTED_NO_CHANGE_MESSAGE,
      );
    }
    throw error;
  }

  if (!deploymentHasProtectedField(isRecord(response) ? response.deployment : undefined)) {
    throw protectedUnsupportedError(
      serverUrl,
      PROTECTED_UNSUPPORTED_NO_CHANGE_MESSAGE,
    );
  }
}

async function assertServerSupportsReleaseGatesForUpdate(
  serverUrl: string,
  token: string | undefined,
  deploymentUrl: string,
  deps: CommandDeps,
): Promise<void> {
  let response: unknown;
  try {
    response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url: deploymentUrl,
    });
  } catch (error) {
    if (error instanceof HttpStatusError && error.isMissingRoute()) {
      throw settingUnsupportedError(
        serverUrl,
        RELEASE_GATES_UNSUPPORTED_NO_CHANGE_MESSAGE,
      );
    }
    throw error;
  }

  const deployment = isRecord(response) ? response.deployment : undefined;
  if (
    !isRecord(deployment) ||
    !("require_promotion" in deployment) ||
    !("require_service_account" in deployment)
  ) {
    throw settingUnsupportedError(
      serverUrl,
      RELEASE_GATES_UNSUPPORTED_NO_CHANGE_MESSAGE,
    );
  }
}

function isGateOnlyUpdateRefusedByOlderServer(
  error: unknown,
): error is HttpProblemError {
  if (
    !(error instanceof HttpProblemError) ||
    error.responseStatus !== 400 ||
    getProblemTypeSuffix(error.problem.type) !== "validation-error"
  ) {
    return false;
  }

  const errors = error.problem.errors;
  if (!Array.isArray(errors)) {
    return true;
  }

  return !errors.some(
    (entry) =>
      isRecord(entry) &&
      (entry.field === "require_promotion" ||
        entry.field === "require_service_account" ||
        entry.field === "protected"),
  );
}

function isMissingRequestedGateFields(
  response: unknown,
  command: Pick<
    DeploymentSettingCommand,
    "requirePromotion" | "requireServiceAccount"
  >,
): boolean {
  const deployment = isRecord(response) ? response.deployment : undefined;
  if (!isRecord(deployment)) {
    return false;
  }

  if (
    command.requirePromotion !== undefined &&
    !("require_promotion" in deployment)
  ) {
    return true;
  }
  if (
    command.requireServiceAccount !== undefined &&
    !("require_service_account" in deployment)
  ) {
    return true;
  }
  return false;
}

function settingUnsupportedError(
  serverUrl: string,
  message: string,
  reason = "release_gates_unsupported",
): ServerFeatureUnavailableError {
  return new ServerFeatureUnavailableError(
    new HttpProblemError(
      {
        detail: message,
        reason,
        status: 501,
        title: "Not supported by this server",
      },
      501,
      serverUrl,
    ),
    message,
  );
}

function appendWarning(
  response: unknown,
  warning: { code: string; detail: string },
): unknown {
  if (!isRecord(response)) {
    return response;
  }
  const existing = Array.isArray(response.warnings) ? response.warnings : [];
  return {
    ...response,
    warnings: [...existing, warning],
  };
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

/**
 * Legacy read fallback for servers predating `GET /v1/deployments/:id` (v0.12.0).
 */
async function readDeploymentLegacy(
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
      const match = await findDeploymentOnApp(
        app.id,
        deploymentId,
        command,
        deps,
      );
      if (match !== undefined) {
        return match;
      }
    }
  }

  return undefined;
}
