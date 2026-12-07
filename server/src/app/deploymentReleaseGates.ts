import type { Deployment, UserAccount } from "../domain";
import { createProblem, type ProblemDetails } from "./problemDetails";

export type ReleaseGateMutation = "create" | "promote";

export interface DeploymentGateWarning {
  code:
    | "service-account-required-enabled"
    | "promotion-guardrail-disabled"
    | "service-account-guardrail-disabled";
  detail: string;
}

/**
 * True when the account is a service account owned by this team (the CI
 * identity). Personal users and foreign-team service accounts are false.
 */
export function isServiceAccountForTeam(
  user: Pick<UserAccount, "ownerTeamId">,
  teamId: string,
): boolean {
  return user.ownerTeamId !== null && user.ownerTeamId === teamId;
}

/**
 * Evaluates per-deployment release guardrails after RBAC. Returns a 403
 * problem when the mutation is refused; null when it may proceed.
 * Promotion is checked before service account.
 */
export function evaluateDeploymentReleaseGates(input: {
  actor: Pick<UserAccount, "ownerTeamId">;
  deployment: Pick<
    Deployment,
    "id" | "name" | "requirePromotion" | "requireServiceAccount" | "teamId"
  >;
  mutation: ReleaseGateMutation;
}): ProblemDetails | null {
  if (input.deployment.requirePromotion && input.mutation === "create") {
    return createPromotionRequiredProblem({
      deploymentId: input.deployment.id,
      deploymentName: input.deployment.name,
    });
  }

  if (
    input.deployment.requireServiceAccount &&
    !isServiceAccountForTeam(input.actor, input.deployment.teamId)
  ) {
    return createServiceAccountRequiredProblem({
      deploymentId: input.deployment.id,
      deploymentName: input.deployment.name,
    });
  }

  return null;
}

export function createPromotionRequiredProblem(input: {
  deploymentId: string;
  deploymentName: string;
}): ProblemDetails {
  return createProblem({
    detail: `deployment "${input.deploymentName}" requires promotion; publish to another deployment first and promote it here`,
    extensions: {
      deployment_id: input.deploymentId,
      deployment_name: input.deploymentName,
      reason: "promotion_required",
    },
    status: 403,
    typeSuffix: "promotion-required",
  });
}

export function createServiceAccountRequiredProblem(input: {
  deploymentId: string;
  deploymentName: string;
}): ProblemDetails {
  return createProblem({
    detail: `deployment "${input.deploymentName}" only accepts releases from a team service account; personal sessions and personal API tokens are refused`,
    extensions: {
      deployment_id: input.deploymentId,
      deployment_name: input.deploymentName,
      reason: "service_account_required",
    },
    status: 403,
    typeSuffix: "service-account-required",
  });
}

/**
 * Operational warnings emitted when a PATCH changes deployment guardrails so
 * every client (both CLIs and the dashboard) surfaces the same notice.
 */
export function deploymentGateUpdateWarnings(
  before: Pick<Deployment, "name" | "requirePromotion" | "requireServiceAccount">,
  after: Pick<Deployment, "name" | "requirePromotion" | "requireServiceAccount">,
): DeploymentGateWarning[] {
  const warnings: DeploymentGateWarning[] = [];

  if (!before.requireServiceAccount && after.requireServiceAccount) {
    warnings.push({
      code: "service-account-required-enabled",
      detail: `deployment "${after.name}" now refuses personal sessions and personal API tokens; make sure CI uses a team service-account token`,
    });
  }

  if (before.requirePromotion && !after.requirePromotion) {
    warnings.push({
      code: "promotion-guardrail-disabled",
      detail: `deployment "${after.name}" no longer requires promotion; anyone with release.deploy can now publish directly`,
    });
  }

  if (before.requireServiceAccount && !after.requireServiceAccount) {
    warnings.push({
      code: "service-account-guardrail-disabled",
      detail: `deployment "${after.name}" no longer requires a service account; personal sessions and personal API tokens with release.deploy can now publish`,
    });
  }

  return warnings;
}
