import { parsePhasedRolloutPatch, type PhasedRolloutPatch } from "../../app/phasedRolloutPolicy";
import { deploymentGateUpdateWarnings } from "../../app/deploymentReleaseGates";
import {
  createProblem,
  createValidationProblem,
  type ProblemDetails,
} from "../../app/problemDetails";
import type {
  AppCreateRouteHandler,
  AppDeleteRouteHandler,
  AppTransferRouteHandler,
  AppUpdateRouteHandler,
  DeploymentCreateRouteHandler,
  DeploymentDeleteRouteHandler,
  DeploymentUpdateRouteHandler,
  IamInvitationCreateHandlerInput,
} from "../../app/types";
import { parseIamInvitationTarget } from "./iamSupport";
import {
  APP_FRAMEWORK_PATTERN,
  DEFAULT_APP_FRAMEWORK,
  INVALID_APP_FRAMEWORK_ERROR,
} from "./routeConstants";
import {
  createAppNotFoundProblem,
  createDeploymentNotFoundProblem,
  createTeamNotFoundProblem,
  type PreparedJsonResponse,
} from "./routeSupport";
import type { AppPlatform, Deployment } from "../../domain";
import {
  isJsonObject,
  parseOptionalAppPlatform,
  parseRequiredTrimmedString,
  requiredStringReason,
  singleFieldValidationProblem,
} from "./routeValidation";
import {
  parseAutoDisablePolicyPatch,
  type AutoDisablePolicyPatch,
} from "../../app/autoDisablePolicy";
import {
  toActiveJobWire,
  toAppWire,
  toDeploymentWire,
} from "./wireSerializers";

export function parseTeamCreateInput(body: unknown):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        name: string;
        owner?: IamInvitationCreateHandlerInput["target"];
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team creation body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const name = parseRequiredTrimmedString(body.name);
  if (name === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "name must be a non-empty string",
        "name",
        requiredStringReason(body.name),
      ),
    };
  }

  if (body.owner === undefined) {
    return {
      kind: "success",
      value: {
        name,
      },
    };
  }

  if (!isJsonObject(body.owner)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "owner must be a JSON object",
        "owner",
        "invalid_type",
      ),
    };
  }

  const owner = parseIamInvitationTarget(body.owner, "owner.", "owner");
  if (owner.kind === "error") {
    return owner;
  }

  return {
    kind: "success",
    value: {
      name,
      owner: owner.value,
    },
  };
}

export function prepareAppCreateResponse(
  result: Awaited<ReturnType<AppCreateRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "created") {
    return {
      body: {
        app: toAppWire(result.app),
        deployments: result.deployments.map(toDeploymentWire),
      },
      status: 201,
    };
  }

  if (result.outcome === "not_found") {
    const problem = createTeamNotFoundProblem(result);
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "conflict") {
    const problem = createProblem({
      detail: "app name already exists within the team",
      status: 409,
      typeSuffix: "app-conflict",
    });

    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createProblem({
    detail: "deployment key generation exhausted",
    status: 500,
  });

  return {
    body: problem,
    status: problem.status,
  };
}

export function prepareAppUpdateResponse(
  result: Awaited<ReturnType<AppUpdateRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "updated") {
    return {
      body: {
        app: toAppWire(result.app),
      },
      status: 200,
    };
  }

  if (result.outcome === "not_found") {
    const problem = createAppNotFoundProblem(result);
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createProblem({
    detail: "app name already exists within the team",
    status: 409,
    typeSuffix: "app-conflict",
  });

  return {
    body: problem,
    status: problem.status,
  };
}

export function prepareAppTransferResponse(
  result: Awaited<ReturnType<AppTransferRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "transferred") {
    return {
      body: {
        app: toAppWire(result.app),
        deployments: result.deployments.map(toDeploymentWire),
      },
      status: 200,
    };
  }

  if (result.outcome === "not_found") {
    const problem =
      result.reason === "destination_team_not_found"
        ? createTeamNotFoundProblem({
            outcome: "not_found",
            reason: "team_not_found",
          })
        : createAppNotFoundProblem({
            outcome: "not_found",
            reason: "app_not_found",
          });
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "invalid") {
    const problem = singleFieldValidationProblem(
      "destination team must be different from the source team",
      "team_id",
      "invalid_value",
    );
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.reason === "active_release_job_exists") {
    const problem = createProblem({
      detail: "app already has an active queued or running release job",
      extensions: {
        active_job: toActiveJobWire(result.activeJob),
      },
      status: 409,
      typeSuffix: "app-conflict",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createProblem({
    detail: "app name already exists within the team",
    status: 409,
    typeSuffix: "app-conflict",
  });

  return {
    body: problem,
    status: problem.status,
  };
}

export function prepareAppDeleteResponse(
  result: Awaited<ReturnType<AppDeleteRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "deleted") {
    return {
      body: {},
      status: 204,
    };
  }

  if (result.outcome === "not_found") {
    const problem = createAppNotFoundProblem({
      outcome: "not_found",
      reason: "app_not_found",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createProblem({
    detail:
      result.reason === "source_release_active_job_exists"
        ? "app has a release that is still used by an active queued or running release job"
        : "app already has an active queued or running release job",
    extensions: {
      active_job: toActiveJobWire(result.activeJob),
    },
    status: 409,
    typeSuffix:
      result.reason === "source_release_active_job_exists"
        ? "active-release-job"
        : "app-conflict",
  });

  return {
    body: problem,
    status: problem.status,
  };
}

export function prepareDeploymentCreateResponse(
  result: Awaited<ReturnType<DeploymentCreateRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "created") {
    return {
      body: {
        deployment: toDeploymentWire(result.deployment),
      },
      status: 201,
    };
  }

  if (result.outcome === "not_found") {
    const problem = createAppNotFoundProblem(result);
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "conflict") {
    const problem = createProblem({
      detail: "deployment name already exists within the app",
      status: 409,
      typeSuffix: "deployment-conflict",
    });
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createProblem({
    detail: "deployment key generation exhausted",
    status: 500,
  });
  return {
    body: problem,
    status: problem.status,
  };
}

export function prepareDeploymentUpdateResponse(
  result: Awaited<ReturnType<DeploymentUpdateRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "updated") {
    const warnings = deploymentGateUpdateWarnings(result.before, result.deployment);
    return {
      body: {
        deployment: toDeploymentWire(result.deployment),
        ...(warnings.length > 0 ? { warnings } : {}),
      },
      status: 200,
    };
  }

  if (result.outcome === "invalid") {
    const problem = singleFieldValidationProblem(
      result.message,
      result.field,
      result.reason,
    );
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "not_found") {
    const problem = createDeploymentNotFoundProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "protected") {
    const problem = createDeploymentProtectedProblem(result.deployment, "rename");
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createProblem({
    detail: "deployment name already exists within the app",
    status: 409,
    typeSuffix: "deployment-conflict",
  });
  return {
    body: problem,
    status: problem.status,
  };
}

export function prepareDeploymentDeleteResponse(
  result: Awaited<ReturnType<DeploymentDeleteRouteHandler>>,
): PreparedJsonResponse {
  if (result.outcome === "deleted") {
    return {
      body: {},
      status: 204,
    };
  }

  if (result.outcome === "not_found") {
    const problem = createDeploymentNotFoundProblem();
    return {
      body: problem,
      status: problem.status,
    };
  }

  if (result.outcome === "protected") {
    const problem = createDeploymentProtectedProblem(result.deployment, "delete");
    return {
      body: problem,
      status: problem.status,
    };
  }

  const problem = createProblem({
    detail:
      result.reason === "source_release_active_job_exists"
        ? "deployment has a release that is still used by an active queued or running release job"
        : "deployment already has an active queued or running release job",
    extensions: {
      active_job: toActiveJobWire(result.activeJob),
    },
    status: 409,
    typeSuffix:
      result.reason === "source_release_active_job_exists"
        ? "active-release-job"
        : "deployment-conflict",
  });
  return {
    body: problem,
    status: problem.status,
  };
}

function createDeploymentProtectedProblem(
  deployment: Deployment,
  verb: "delete" | "rename",
): ProblemDetails {
  return createProblem({
    detail: `deployment "${deployment.name}" is protected; only a team admin or owner can ${verb} it, or unprotect it first`,
    extensions: {
      deployment_id: deployment.id,
      deployment_name: deployment.name,
      reason: "deployment_protected",
    },
    status: 403,
    typeSuffix: "deployment-protected",
  });
}

/**
 * The `framework` and `platform` filters of the team apps list: each absent
 * means every app. The server compares the framework and knows nothing else
 * about it — which apps a client wants to see is the client's business.
 */
export function parseTeamAppsListFilter(query: unknown):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: { framework?: string; platform?: AppPlatform };
    } {
  const value: { framework?: string; platform?: AppPlatform } = {};
  const framework = isJsonObject(query) ? query.framework : undefined;
  if (framework !== undefined) {
    // A repeated parameter arrives as an array, which is not a string either.
    const parsed = parseAppFramework(framework);
    if (parsed.kind === "error") {
      return parsed;
    }
    value.framework = parsed.value;
  }

  const platform = isJsonObject(query) ? query.platform : undefined;
  if (platform !== undefined) {
    const parsed = parseOptionalAppPlatform(platform, "platform");
    if (parsed.kind === "error") {
      return parsed;
    }
    if (parsed.value !== null) {
      value.platform = parsed.value;
    }
  }

  return { kind: "success", value };
}

/** Shared by every app route that takes a `framework`, on the same terms. */
function parseAppFramework(value: unknown):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: string;
    } {
  if (typeof value !== "string") {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        INVALID_APP_FRAMEWORK_ERROR,
        "framework",
        "invalid_type",
      ),
    };
  }

  if (!APP_FRAMEWORK_PATTERN.test(value)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        INVALID_APP_FRAMEWORK_ERROR,
        "framework",
        "invalid_format",
      ),
    };
  }

  return {
    kind: "success",
    value,
  };
}

export function parseAppCreateInput(body: unknown):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        framework: string;
        name: string;
        platform: AppPlatform | null;
        requireCodeSigning: boolean;
        teamId: string;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "app creation body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const teamId = parseRequiredTrimmedString(body.team_id);
  if (teamId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team_id must be a non-empty string",
        "team_id",
        requiredStringReason(body.team_id),
      ),
    };
  }

  const name = parseRequiredTrimmedString(body.name);
  if (name === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "name must be a non-empty string",
        "name",
        requiredStringReason(body.name),
      ),
    };
  }

  if (
    body.require_code_signing !== undefined &&
    typeof body.require_code_signing !== "boolean"
  ) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "require_code_signing must be a boolean",
        "require_code_signing",
        "invalid_type",
      ),
    };
  }

  let framework = DEFAULT_APP_FRAMEWORK;
  if (body.framework !== undefined) {
    const parsed = parseAppFramework(body.framework);
    if (parsed.kind === "error") {
      return parsed;
    }
    framework = parsed.value;
  }

  const platform = parseOptionalAppPlatform(body.platform, "platform");
  if (platform.kind === "error") {
    return platform;
  }

  return {
    kind: "success",
    value: {
      framework,
      name,
      platform: platform.value,
      requireCodeSigning: body.require_code_signing === true,
      teamId,
    },
  };
}

export function parseAppUpdateInput(
  appId: string,
  body: unknown,
):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        appId: string;
        framework?: string;
        name?: string;
        platform?: AppPlatform | null;
        requireCodeSigning?: boolean;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "app update body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const hasName = body.name !== undefined;
  const hasRequireCodeSigning = body.require_code_signing !== undefined;
  const hasFramework = body.framework !== undefined;
  const hasPlatform = body.platform !== undefined;
  if (!hasName && !hasRequireCodeSigning && !hasFramework && !hasPlatform) {
    return {
      kind: "error",
      problem: createValidationProblem(
        "app update body must include name, require_code_signing, framework or platform",
      ),
    };
  }

  const value: {
    appId: string;
    framework?: string;
    name?: string;
    platform?: AppPlatform | null;
    requireCodeSigning?: boolean;
  } = {
    appId,
  };

  if (hasName) {
    const name = parseRequiredTrimmedString(body.name);
    if (name === null) {
      return {
        kind: "error",
        problem: singleFieldValidationProblem(
          "name must be a non-empty string",
          "name",
          requiredStringReason(body.name),
        ),
      };
    }
    value.name = name;
  }

  if (hasRequireCodeSigning) {
    if (typeof body.require_code_signing !== "boolean") {
      return {
        kind: "error",
        problem: singleFieldValidationProblem(
          "require_code_signing must be a boolean",
          "require_code_signing",
          "invalid_type",
        ),
      };
    }
    value.requireCodeSigning = body.require_code_signing;
  }

  if (hasFramework) {
    const framework = parseAppFramework(body.framework);
    if (framework.kind === "error") {
      return framework;
    }
    value.framework = framework.value;
  }

  if (hasPlatform) {
    const platform = parseOptionalAppPlatform(body.platform, "platform");
    if (platform.kind === "error") {
      return platform;
    }
    value.platform = platform.value;
  }

  return {
    kind: "success",
    value,
  };
}

export function parseAppTransferInput(
  appId: string,
  body: unknown,
):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        appId: string;
        destinationTeamId: string;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "app transfer body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const destinationTeamId = parseRequiredTrimmedString(body.team_id);
  if (destinationTeamId === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "team_id must be a non-empty string",
        "team_id",
        requiredStringReason(body.team_id),
      ),
    };
  }

  return {
    kind: "success",
    value: {
      appId,
      destinationTeamId,
    },
  };
}

export function parseDeploymentCreateInput(
  appId: string,
  body: unknown,
):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        appId: string;
        name: string;
        protected?: boolean;
        requirePromotion?: boolean;
        requireServiceAccount?: boolean;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "deployment creation body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const name = parseRequiredTrimmedString(body.name);
  if (name === null) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "name must be a non-empty string",
        "name",
        requiredStringReason(body.name),
      ),
    };
  }

  const gates = parseDeploymentGateFields(body);
  if (gates.kind === "error") {
    return gates;
  }

  return {
    kind: "success",
    value: {
      appId,
      name,
      ...gates.value,
    },
  };
}

export function parseDeploymentUpdateInput(
  deploymentId: string,
  body: unknown,
):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        phasedRollout?: PhasedRolloutPatch;
        autoDisable?: AutoDisablePolicyPatch;
        deploymentId: string;
        name?: string;
        protected?: boolean;
        requirePromotion?: boolean;
        requireServiceAccount?: boolean;
      };
    } {
  if (!isJsonObject(body)) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "deployment update body must be a JSON object",
        "body",
        "invalid_type",
      ),
    };
  }

  const hasName = body.name !== undefined;
  const hasAutoDisable = body.auto_disable !== undefined;
  const hasRequirePromotion = body.require_promotion !== undefined;
  const hasRequireServiceAccount = body.require_service_account !== undefined;
  const hasProtected = body.protected !== undefined;

  if (
    !hasName &&
    body.phased_rollout === undefined &&
    !hasAutoDisable &&
    !hasRequirePromotion &&
    !hasRequireServiceAccount &&
    !hasProtected
  ) {
    return {
      kind: "error",
      problem: singleFieldValidationProblem(
        "deployment update body must include name, phased_rollout, auto_disable, require_promotion, require_service_account or protected",
        "body",
        "required",
      ),
    };
  }

  const value: {
    phasedRollout?: PhasedRolloutPatch;
    autoDisable?: AutoDisablePolicyPatch;
    deploymentId: string;
    name?: string;
    protected?: boolean;
    requirePromotion?: boolean;
    requireServiceAccount?: boolean;
  } = { deploymentId };

  if (hasName) {
    const name = parseRequiredTrimmedString(body.name);
    if (name === null) {
      return {
        kind: "error",
        problem: singleFieldValidationProblem(
          "name must be a non-empty string",
          "name",
          requiredStringReason(body.name),
        ),
      };
    }
    value.name = name;
  }

  if (body.phased_rollout !== undefined) {
    const parsed = parsePhasedRolloutPatch(body.phased_rollout);
    if (parsed.kind === "error") {
      return { kind: "error", problem: singleFieldValidationProblem(parsed.message, parsed.field, "invalid_value") };
    }
    value.phasedRollout = parsed.value;
  }

  if (hasAutoDisable) {
    const parsed = parseAutoDisablePolicyPatch(body.auto_disable);
    if (parsed.kind === "error") {
      return {
        kind: "error",
        problem: singleFieldValidationProblem(
          parsed.message,
          parsed.field,
          parsed.reason,
        ),
      };
    }
    value.autoDisable = parsed.value;
  }

  const gates = parseDeploymentGateFields(body);
  if (gates.kind === "error") {
    return gates;
  }
  Object.assign(value, gates.value);

  return {
    kind: "success",
    value,
  };
}

function parseDeploymentGateFields(body: Record<string, unknown>):
  | {
      kind: "error";
      problem: ProblemDetails;
    }
  | {
      kind: "success";
      value: {
        protected?: boolean;
        requirePromotion?: boolean;
        requireServiceAccount?: boolean;
      };
    } {
  const value: {
    protected?: boolean;
    requirePromotion?: boolean;
    requireServiceAccount?: boolean;
  } = {};

  if (body.require_promotion !== undefined) {
    if (typeof body.require_promotion !== "boolean") {
      return {
        kind: "error",
        problem: singleFieldValidationProblem(
          "require_promotion must be a boolean",
          "require_promotion",
          "invalid_type",
        ),
      };
    }
    value.requirePromotion = body.require_promotion;
  }

  if (body.require_service_account !== undefined) {
    if (typeof body.require_service_account !== "boolean") {
      return {
        kind: "error",
        problem: singleFieldValidationProblem(
          "require_service_account must be a boolean",
          "require_service_account",
          "invalid_type",
        ),
      };
    }
    value.requireServiceAccount = body.require_service_account;
  }

  if (body.protected !== undefined) {
    if (typeof body.protected !== "boolean") {
      return {
        kind: "error",
        problem: singleFieldValidationProblem(
          "protected must be a boolean",
          "protected",
          "invalid_type",
        ),
      };
    }
    value.protected = body.protected;
  }

  return { kind: "success", value };
}
