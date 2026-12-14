import type { DeploymentCreateCommand } from "../commandTypes";
import { authenticatedRequest } from "../authenticatedRequest";
import { HttpStatusError } from "../http";
import { isRecord } from "../output";
import {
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
import { resolveAppId } from "./resolveNames";
import { buildApiUrl, type CommandDeps } from "./shared";

const RELEASE_GATES_UNSUPPORTED_CREATE_NO_CHANGE_MESSAGE =
  "This server does not support deployment release gates (server too old). Upgrade the server and re-run; no deployment was created.";

const RELEASE_GATES_UNSUPPORTED_CREATE_IGNORED_MESSAGE =
  "This server does not support deployment release gates (server too old), so the deployment was created without the requested guardrails. Upgrade the server and apply them with `cmpatch deployment setting`.";

const RELEASE_GATES_UNSUPPORTED_FALSE_WARNING =
  "This server does not support deployment release gates (server too old); the =false gate flags had no effect.";

export async function executeDeploymentCreate(
  command: DeploymentCreateCommand,
  deps: CommandDeps,
): Promise<unknown> {
  const appId = await resolveAppId(
    command.app,
    command.serverUrl,
    command.token,
    deps,
  );

  const hasGateFlags =
    command.requirePromotion !== undefined ||
    command.requireServiceAccount !== undefined;
  const enablesGate =
    command.requirePromotion === true || command.requireServiceAccount === true;

  // Check server support before POST when enabling a guardrail so an older
  // server cannot create an unprotected deployment while silently ignoring the
  // requested gate flags.
  if (enablesGate) {
    await assertServerSupportsReleaseGatesForCreate(
      command.serverUrl,
      command.token,
      deps,
    );
  }

  if (command.protected === true) {
    await assertServerSupportsProtectedForCreate(appId, command, deps);
  }

  const body: {
    name: string;
    protected?: boolean;
    require_promotion?: boolean;
    require_service_account?: boolean;
  } = {
    name: command.name,
  };
  if (command.requirePromotion !== undefined) {
    body.require_promotion = command.requirePromotion;
  }
  if (command.requireServiceAccount !== undefined) {
    body.require_service_account = command.requireServiceAccount;
  }
  if (command.protected !== undefined) {
    body.protected = command.protected;
  }

  const response = await authenticatedRequest(deps, {
    init: {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        "idempotency-key": deps.randomUUID(),
      },
      method: "POST",
    },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/apps/${encodeURIComponent(appId)}/deployments`,
    ),
  });

  const warnings: Array<{ code: string; detail: string }> = [];
  if (hasGateFlags && isMissingRequestedGateFields(response, command)) {
    if (enablesGate) {
      throw releaseGatesUnsupportedError(
        command.serverUrl,
        RELEASE_GATES_UNSUPPORTED_CREATE_IGNORED_MESSAGE,
      );
    }
    warnings.push({
      code: "release-gates-unsupported",
      detail: RELEASE_GATES_UNSUPPORTED_FALSE_WARNING,
    });
  }

  const created = isRecord(response) ? response.deployment : undefined;
  if (
    command.protected !== undefined &&
    isRecord(created) &&
    !deploymentHasProtectedField(created)
  ) {
    if (command.protected) {
      throw protectedUnsupportedError(
        command.serverUrl,
        PROTECTED_UNSUPPORTED_IGNORED_MESSAGE,
      );
    }
    warnings.push(PROTECTED_UNSUPPORTED_FALSE_WARNING);
  }

  if (warnings.length > 0 && isRecord(response)) {
    const existing = Array.isArray(response.warnings) ? response.warnings : [];
    return { ...response, warnings: [...existing, ...warnings] };
  }

  return response;
}

/**
 * Refuses `--protected` before the POST when the app's deployments come back
 * without `protected`. An app with no deployments proves nothing; the check
 * on the created deployment covers that case.
 */
async function assertServerSupportsProtectedForCreate(
  appId: string,
  command: DeploymentCreateCommand,
  deps: CommandDeps,
): Promise<void> {
  const listed = await authenticatedRequest(deps, {
    init: { method: "GET" },
    serverUrl: command.serverUrl,
    token: command.token,
    url: buildApiUrl(
      command.serverUrl,
      `/v1/apps/${encodeURIComponent(appId)}/deployments`,
    ),
  });
  const deployments = isRecord(listed) ? listed.deployments : undefined;
  if (
    Array.isArray(deployments) &&
    deployments.some((deployment) => !deploymentHasProtectedField(deployment))
  ) {
    throw protectedUnsupportedError(
      command.serverUrl,
      PROTECTED_UNSUPPORTED_NO_CHANGE_MESSAGE,
    );
  }
}

async function assertServerSupportsReleaseGatesForCreate(
  serverUrl: string,
  token: string | undefined,
  deps: CommandDeps,
): Promise<void> {
  let response: unknown;
  try {
    response = await authenticatedRequest(deps, {
      init: { method: "GET" },
      serverUrl,
      token,
      url: buildApiUrl(serverUrl, "/v1/users/me"),
    });
  } catch (error) {
    if (error instanceof HttpStatusError && error.isMissingRoute()) {
      throw releaseGatesUnsupportedError(
        serverUrl,
        RELEASE_GATES_UNSUPPORTED_CREATE_NO_CHANGE_MESSAGE,
      );
    }
    throw error;
  }

  const user = isRecord(response) ? response.user : undefined;
  if (!isRecord(user) || !("owner_team_id" in user)) {
    throw releaseGatesUnsupportedError(
      serverUrl,
      RELEASE_GATES_UNSUPPORTED_CREATE_NO_CHANGE_MESSAGE,
    );
  }
}

function isMissingRequestedGateFields(
  response: unknown,
  command: Pick<
    DeploymentCreateCommand,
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

function releaseGatesUnsupportedError(
  serverUrl: string,
  message: string,
): ServerFeatureUnavailableError {
  return new ServerFeatureUnavailableError(
    new HttpProblemError(
      {
        detail: message,
        reason: "release_gates_unsupported",
        status: 501,
        title: "Not supported by this server",
      },
      501,
      serverUrl,
    ),
    message,
  );
}
